import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import childProcess, { execFile, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import { resolvePythonBin } from '../src/physicalExecution/pythonBin.ts';
import { analyzeVideoTutorial, compareVideoTutorial, extractVideoTutorialFrames } from '../src/autonomy/videoTutorial.ts';

const execFileAsync = promisify(execFile);
let directory: string;
let cuts: Buffer;
let motion: Buffer;
let separatedMotion: Buffer;
let alteredCuts: Buffer;
let alteredEnds: Buffer;
let differentFps: Buffer;

async function makeVideo(name: string, values: number[], fps = 10, width = 160, height = 90): Promise<Buffer> {
  const output = join(directory, name);
  const script = [
    'import cv2, numpy as np, sys',
    'values = [int(x) for x in sys.argv[2].split(",")]',
    'fps = float(sys.argv[3])',
    'width, height = int(sys.argv[4]), int(sys.argv[5])',
    'writer = cv2.VideoWriter(sys.argv[1], cv2.VideoWriter_fourcc(*"MJPG"), fps, (width, height))',
    'if not writer.isOpened(): raise RuntimeError("MJPG codec unavailable")',
    'try:',
    '    for value in values: writer.write(np.full((height, width, 3), value, dtype=np.uint8))',
    'finally: writer.release()',
  ].join('\n');
  await execFileAsync(resolvePythonBin(), ['-c', script, output, values.join(','), String(fps), String(width), String(height)], {
    cwd: join(process.cwd(), 'python_service'),
    env: { ...process.env, DSH_FORCE_LEGACY_SYSTEM: '1' },
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  });
  return readFile(output);
}

async function makeSinglePixelDifference(): Promise<[Buffer, Buffer]> {
  const referencePath = join(directory, 'tiny-reference.avi');
  const candidatePath = join(directory, 'tiny-candidate.avi');
  const script = [
    'import cv2, numpy as np, sys',
    'width, height = 1920, 1080',
    'writers = [cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"MJPG"), 10, (width, height)) for path in sys.argv[1:3]]',
    'if not all(writer.isOpened() for writer in writers): raise RuntimeError("MJPG codec unavailable")',
    'try:',
    '    for index, writer in enumerate(writers):',
    '        frame = np.zeros((height, width, 3), dtype=np.uint8)',
    '        if index == 1: frame[0, 0] = 255',
    '        writer.write(frame)',
    'finally:',
    '    for writer in writers: writer.release()',
  ].join('\n');
  await execFileAsync(resolvePythonBin(), ['-c', script, referencePath, candidatePath], {
    cwd: join(process.cwd(), 'python_service'),
    env: { ...process.env, DSH_FORCE_LEGACY_SYSTEM: '1' },
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  });
  return [await readFile(referencePath), await readFile(candidatePath)];
}

async function withChildInjection(
  source: string,
  environment: Record<string, string>,
  action: () => Promise<void>,
): Promise<void> {
  const site = await mkdtemp(join(directory, 'site-'));
  await writeFile(join(site, 'sitecustomize.py'), source);
  const previousPath = process.env.PYTHONPATH;
  const previousEnvironment = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  process.env.PYTHONPATH = previousPath ? `${site}${delimiter}${previousPath}` : site;
  Object.assign(process.env, environment);
  try {
    await action();
  } finally {
    if (previousPath === undefined) delete process.env.PYTHONPATH;
    else process.env.PYTHONPATH = previousPath;
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(site, { recursive: true, force: true });
  }
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'dsh-video-tutorial-'));
  cuts = await makeVideo('cuts.avi', [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0]);
  motion = await makeVideo('motion.avi', [0, 64, 128, 192, 255, 255, 255]);
  separatedMotion = await makeVideo('separated-motion.avi', [0, 32, 64, 0, 0, 0, 32, 64, 0]);
  alteredCuts = await makeVideo('altered-cuts.avi', [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 32]);
  alteredEnds = await makeVideo('altered-ends.avi', [32, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 32]);
  differentFps = await makeVideo('different-fps.avi', [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0], 5);
});

after(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

test('视频教程分析保留真实切点帧号、逐帧差分与媒体时间', async () => {
  const result = await analyzeVideoTutorial(cuts, { source: 'cuts.avi' });
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.video.frameCount, 12);
  assert.ok(Math.abs(result.video.durationMs - 1200) <= 1);
  assert.equal(result.video.timeBasis, 'frame-index/fps');
  assert.deepEqual(result.cuts.map(cut => cut.frameIndex), [4, 8]);
  assert.equal(result.frameDelta.length, 11);
  assert.ok(result.frameDelta.find(delta => delta.frameIndex === 4)!.meanAbsDelta > 0.9);
  assert.match(result.source.sha256, /^[a-f0-9]{64}$/);
});

test('视频教程分析把连续运动合成带起止帧和持续时间的区间', async () => {
  const result = await analyzeVideoTutorial(motion, { source: 'motion.avi' });
  assert.equal(result.video.frameCount, 7);
  assert.equal(result.motionSegments.length, 1);
  const segment = result.motionSegments[0];
  assert.equal(segment.startFrame, 0);
  assert.equal(segment.endFrame, 4);
  assert.equal(segment.durationMs, 400);
  assert.ok(segment.peakDelta > 0.1);
});

test('视频教程分析同步快照输入，调用后篡改不改变结果', async () => {
  const mutable = new Uint8Array(cuts);
  const pending = analyzeVideoTutorial(mutable, { source: 'cuts.avi' });
  mutable.fill(0);
  const result = await pending;
  assert.equal(result.video.frameCount, 12);
});

test('视频教程分析严格拒绝非法来源、容量和时间参数', async () => {
  for (const options of [
    { source: ' cuts.avi' },
    { source: 'x'.repeat(129) },
    { source: 'cuts.avi', maxBytes: 0 },
    { source: 'cuts.avi', maxBytes: cuts.length - 1 },
    { source: 'cuts.avi', maxFrames: 0 },
    { source: 'cuts.avi', maxDurationMs: 0 },
    { source: 'cuts.avi', maxSide: 0 },
    { source: 'cuts.avi', maxPixels: 0 },
    { source: 'cuts.avi', timeoutMs: 0 },
    { source: 'cuts.avi', timeoutMs: 1.5 },
  ]) {
    await assert.rejects(analyzeVideoTutorial(cuts, options), /source|byte|frame|duration|side|pixel|timeout/i);
  }
  await assert.rejects(analyzeVideoTutorial('not bytes' as unknown as Uint8Array, { source: 'cuts.avi' }), /bytes/i);
  await assert.rejects(analyzeVideoTutorial(new Uint8Array(), { source: 'empty.avi' }), /bytes/i);
});

test('视频教程分析在 1ms 截止时终止子进程而不是无限等待', async () => {
  await assert.rejects(analyzeVideoTutorial(cuts, { source: 'cuts.avi', timeoutMs: 1 }), /timed out|deadline/i);
});

test('视频教程分析拒绝损坏视频并保留失败分类', async () => {
  await assert.rejects(
    analyzeVideoTutorial(Buffer.from('not a video'), { source: 'broken.avi' }),
    /video|decode|frame/i,
  );
});

test('视频教程分析把精确帧上限的干净 EOF 与截断区分开', async () => {
  const result = await analyzeVideoTutorial(cuts, { source: 'cuts.avi', maxFrames: 12 });
  assert.equal(result.video.frameCount, 12);
  assert.equal(result.frames.truncated, false);
});

test('视频教程分析拒绝部分解码而不是把不完整时序报成完整', async () => {
  await assert.rejects(
    analyzeVideoTutorial(cuts.subarray(0, cuts.length - 500), { source: 'partial.avi' }),
    { name: 'VideoTutorialError', kind: 'decode-failure' },
  );
});

test('视频教程分析按输入字节终止超限 stdout', async () => {
  await withChildInjection(
    'import sys\nsys.stdout.write(" " * (4 * 1024 * 1024 + 1))\nsys.stdout.flush()\n',
    {},
    async () => {
      await assert.rejects(
        analyzeVideoTutorial(cuts, { source: 'cuts.avi' }),
        { name: 'VideoTutorialError', kind: 'output-limit' },
      );
    },
  );
});

test('视频教程分析在输出超限且子进程忽略 SIGTERM 时升级 SIGKILL', { timeout: 5_000 }, async t => {
  const child = new EventEmitter() as ChildProcess;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  const signals: string[] = [];
  child.kill = ((signal?: NodeJS.Signals | number) => {
    signals.push(String(signal));
    if (signal === 'SIGKILL') queueMicrotask(() => child.emit('exit', null, 'SIGKILL'));
    return true;
  }) as typeof child.kill;
  const spawnMock = t.mock.method(childProcess, 'spawn', (() => {
    queueMicrotask(() => child.stdout!.emit('data', Buffer.alloc(4 * 1024 * 1024 + 1)));
    return child;
  }) as typeof childProcess.spawn);
  syncBuiltinESMExports();
  let guard: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(Promise.race([
      analyzeVideoTutorial(cuts, { source: 'cuts.avi', timeoutMs: 10_000 }),
      new Promise<never>((_, reject) => {
        guard = setTimeout(() => reject(new Error('output-limit stop did not settle')), 2_000);
      }),
    ]), { name: 'VideoTutorialError', kind: 'output-limit' });
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  } finally {
    if (guard !== undefined) clearTimeout(guard);
    spawnMock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('视频教程分析在直接子进程退出但后代持管 stdio 时按截止结算', { timeout: 5_000 }, async t => {
  const child = new EventEmitter() as ChildProcess;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  const signals: string[] = [];
  child.kill = ((signal?: NodeJS.Signals | number) => {
    signals.push(String(signal));
    if (signal === 'SIGTERM') queueMicrotask(() => child.emit('exit', null, 'SIGTERM'));
    return true;
  }) as typeof child.kill;
  const spawnMock = t.mock.method(childProcess, 'spawn', (() => child) as typeof childProcess.spawn);
  syncBuiltinESMExports();
  let guard: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(Promise.race([
      analyzeVideoTutorial(cuts, { source: 'cuts.avi', timeoutMs: 10 }),
      new Promise<never>((_, reject) => {
        guard = setTimeout(() => reject(new Error('timeout stop did not settle')), 2_000);
      }),
    ]), { name: 'VideoTutorialError', kind: 'timeout' });
    assert.deepEqual(signals, ['SIGTERM']);
    assert.equal(child.stdout.destroyed, true);
    assert.equal(child.stderr.destroyed, true);
    assert.equal(child.stdin.destroyed, true);
  } finally {
    if (guard !== undefined) clearTimeout(guard);
    spawnMock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('视频教程分析在输出超限且后代持管 stdio 时按限额结算', { timeout: 5_000 }, async t => {
  const child = new EventEmitter() as ChildProcess;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  const signals: string[] = [];
  child.kill = ((signal?: NodeJS.Signals | number) => {
    signals.push(String(signal));
    if (signal === 'SIGTERM') queueMicrotask(() => child.emit('exit', null, 'SIGTERM'));
    return true;
  }) as typeof child.kill;
  const spawnMock = t.mock.method(childProcess, 'spawn', (() => {
    queueMicrotask(() => child.stdout!.emit('data', Buffer.alloc(4 * 1024 * 1024 + 1)));
    return child;
  }) as typeof childProcess.spawn);
  syncBuiltinESMExports();
  let guard: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(Promise.race([
      analyzeVideoTutorial(cuts, { source: 'cuts.avi', timeoutMs: 10_000 }),
      new Promise<never>((_, reject) => {
        guard = setTimeout(() => reject(new Error('output-limit stop did not settle')), 2_000);
      }),
    ]), { name: 'VideoTutorialError', kind: 'output-limit' });
    assert.deepEqual(signals, ['SIGTERM']);
    assert.equal(child.stdout.destroyed, true);
    assert.equal(child.stderr.destroyed, true);
    assert.equal(child.stdin.destroyed, true);
  } finally {
    if (guard !== undefined) clearTimeout(guard);
    spawnMock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('视频教程分析拒绝缺帧、伪切点、伪运动时长、错摘要和变阈值的子进程输出', async () => {
  const injection = [
    'import json, os',
    'original = json.dump',
    'def dump(value, *args, **kwargs):',
    '    if isinstance(value, dict) and value.get("schemaVersion") == 1:',
    '        mode = os.environ["DSH_VIDEO_TEST_CORRUPT"]',
    '        if mode == "missing-delta": value["frameDelta"].pop()',
    '        elif mode == "cut-delta": value["cuts"][0]["delta"] = 0',
    '        elif mode == "cut-frame": value["cuts"][0]["frameIndex"] = 1',
    '        elif mode == "motion-duration": value["motionSegments"][0]["durationMs"] += 1',
    '        elif mode == "source-sha": value["source"]["sha256"] = "0" * 64',
    '        elif mode == "threshold": value["analysis"]["cutThreshold"] = 0.1',
    '        elif mode == "video-dimensions": value["video"]["width"] = value["video"]["height"] = 200',
    '    return original(value, *args, **kwargs)',
    'json.dump = dump',
  ].join('\n');
  for (const mode of ['missing-delta', 'cut-delta', 'cut-frame', 'motion-duration', 'source-sha', 'threshold', 'video-dimensions']) {
    await withChildInjection(injection, { DSH_VIDEO_TEST_CORRUPT: mode }, async () => {
      await assert.rejects(
        analyzeVideoTutorial(mode === 'motion-duration' ? motion : cuts, {
          source: 'corrupt.avi',
          ...(mode === 'video-dimensions' ? { maxSide: 160, maxPixels: 160 * 90 } : {}),
        }),
        { name: 'VideoTutorialError', kind: 'invalid-output' },
      );
    });
  }
});

test('视频教程代表帧保留首帧、切点与运动起止/中点证据', async () => {
  const cutSelection = await extractVideoTutorialFrames(cuts, { source: 'cuts.avi' });
  assert.deepEqual(cutSelection.images.map(image => image.frameIndex), [0, 4, 8]);
  assert.deepEqual(cutSelection.images.map(image => image.reasons), [['first'], ['cut'], ['cut']]);
  assert.equal(cutSelection.images[1].timeMs, 400);
  assert.equal(cutSelection.selection.truncated, false);
  for (const image of cutSelection.images) {
    assert.equal(image.encoding, 'jpeg');
    assert.equal(image.width, 160);
    assert.equal(image.height, 90);
    assert.equal(Buffer.from(image.bytes.subarray(0, 2)).toString('hex'), 'ffd8');
    assert.equal(createHash('sha256').update(image.bytes).digest('hex'), image.sha256);
  }

  const motionSelection = await extractVideoTutorialFrames(motion, { source: 'motion.avi' });
  assert.deepEqual(motionSelection.images.map(image => image.frameIndex), [0, 2, 4]);
  assert.deepEqual(motionSelection.images.map(image => image.reasons), [
    ['first', 'motion-start'], ['motion-middle'], ['motion-end'],
  ]);
  assert.equal(motionSelection.images[2].timeMs, 400);
});

test('视频教程代表帧上限按优先级截断且不改变帧号顺序', async () => {
  const result = await extractVideoTutorialFrames(cuts, { source: 'cuts.avi', maxSelectedFrames: 2 });
  assert.deepEqual(result.images.map(image => image.frameIndex), [0, 4]);
  assert.equal(result.selection.truncated, true);
  assert.equal(result.selection.maxFrames, 2);
});

test('视频教程代表帧上限按原因优先级而非区间先后截断', async () => {
  const result = await extractVideoTutorialFrames(separatedMotion, {
    source: 'separated-motion.avi',
    maxSelectedFrames: 3,
  });
  assert.deepEqual(result.motionSegments.map(segment => [segment.startFrame, segment.endFrame]), [[0, 3], [5, 8]]);
  assert.deepEqual(result.images.map(image => image.frameIndex), [0, 1, 5]);
  assert.deepEqual(result.images.map(image => image.reasons), [
    ['first', 'motion-start'], ['motion-middle'], ['motion-start'],
  ]);
  assert.equal(result.selection.truncated, true);
});

test('视频教程代表帧同步快照输入并严格拒绝非法容量参数', async () => {
  const mutable = new Uint8Array(cuts);
  const pending = extractVideoTutorialFrames(mutable, { source: 'cuts.avi' });
  mutable.fill(0);
  const result = await pending;
  assert.deepEqual(result.images.map(image => image.frameIndex), [0, 4, 8]);
  for (const options of [
    { source: 'cuts.avi', maxFrames: 0 },
    { source: 'cuts.avi', maxImageBytes: 0 },
    { source: 'cuts.avi', maxTotalImageBytes: 0 },
  ]) {
    await assert.rejects(extractVideoTutorialFrames(cuts, options), /frame|image|byte/i);
  }
});

test('视频教程代表帧拒绝损坏视频与不完整解码', async () => {
  await assert.rejects(
    extractVideoTutorialFrames(Buffer.from('not a video'), { source: 'broken.avi' }),
    /video|decode|frame/i,
  );
  await assert.rejects(
    extractVideoTutorialFrames(cuts.subarray(0, cuts.length - 500), { source: 'partial.avi' }),
    { name: 'VideoTutorialError', kind: 'decode-failure' },
  );
});

test('视频教程代表帧拒绝伪造时序、帧身份、摘要与 JPEG 证据', async () => {
  const injection = [
    'import base64, hashlib, json, os',
    'original = json.dump',
    'def dump(value, *args, **kwargs):',
    '    if isinstance(value, dict) and value.get("schemaVersion") == 1 and "images" in value:',
    '        mode = os.environ["DSH_VIDEO_FRAME_CORRUPT"]',
    '        if mode == "delta": value["frameDelta"][0]["meanAbsDelta"] = 0.99',
    '        elif mode == "cut": value["cuts"][0]["frameIndex"] = 3',
    '        elif mode == "motion": value["motionSegments"][0]["durationMs"] += 1',
    '        elif mode == "frame": value["images"][0]["frameIndex"] = 1',
    '        elif mode == "reasons": value["images"][0]["reasons"] = ["cut"]',
    '        elif mode == "digest": value["images"][0]["sha256"] = "0" * 64',
    '        elif mode == "dimensions": value["images"][0]["width"] += 1',
    '        elif mode == "data": value["images"][0]["data"] = "not base64!"',
    '        elif mode == "jpeg-structure":',
    '            data = bytes.fromhex("ffd8ffc0000708005a00a0ffd9")',
    '            value["images"][0]["data"] = base64.b64encode(data).decode("ascii")',
    '            value["images"][0]["sha256"] = hashlib.sha256(data).hexdigest()',
    '        elif mode == "dimension-limit":',
    '            import cv2, numpy as np',
    '            ok, encoded = cv2.imencode(".jpg", np.zeros((200, 200, 3), dtype=np.uint8))',
    '            data = encoded.tobytes()',
    '            value["video"]["width"] = value["video"]["height"] = 200',
    '            value["images"][0]["width"] = value["images"][0]["height"] = 200',
    '            value["images"][0]["data"] = base64.b64encode(data).decode("ascii")',
    '            value["images"][0]["sha256"] = hashlib.sha256(data).hexdigest()',
    '        elif mode == "count": value["frames"]["selectedCount"] -= 1',
    '        elif mode == "truncated": value["selection"]["truncated"] = not value["selection"]["truncated"]',
    '    return original(value, *args, **kwargs)',
    'json.dump = dump',
  ].join('\n');
  for (const mode of [
    'delta', 'cut', 'motion', 'frame', 'reasons', 'digest', 'dimensions', 'data',
    'jpeg-structure', 'dimension-limit', 'count', 'truncated',
  ]) {
    await withChildInjection(injection, { DSH_VIDEO_FRAME_CORRUPT: mode }, async () => {
      await assert.rejects(
        extractVideoTutorialFrames(mode === 'motion' ? motion : cuts, {
          source: 'corrupt.avi',
          ...(mode === 'dimension-limit' ? { maxSide: 160, maxPixels: 160 * 90 } : {}),
        }),
        { name: 'VideoTutorialError', kind: 'invalid-output' },
      );
    });
  }
});

test('视频教程代表帧执行单帧与总图像字节上限', async () => {
  await assert.rejects(
    extractVideoTutorialFrames(cuts, { source: 'cuts.avi', maxImageBytes: 1 }),
    { name: 'VideoTutorialError', kind: 'frame-output-limit' },
  );
  await assert.rejects(
    extractVideoTutorialFrames(cuts, { source: 'cuts.avi', maxTotalImageBytes: 1 }),
    { name: 'VideoTutorialError', kind: 'frame-output-limit' },
  );
});

test('视频逐帧比较对相同解码序列报告全帧精确一致', async () => {
  const result = await compareVideoTutorial(cuts, cuts, {
    referenceSource: 'reference.avi',
    candidateSource: 'candidate.avi',
  });
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.video.frameCount, 12);
  assert.equal(result.frames.comparedFrames, 12);
  assert.equal(result.frames.nativeReadPreemptible, false);
  assert.equal(result.comparison.metric, 'bgr-mean-absolute-delta/255');
  assert.equal(result.comparison.exactFrameCount, 12);
  assert.equal(result.comparison.differingFrameCount, 0);
  assert.equal(result.comparison.firstDifferenceFrame, null);
  assert.equal(result.comparison.lastDifferenceFrame, null);
  assert.equal(result.comparison.meanFrameDelta, 0);
  assert.equal(result.comparison.peakFrameDelta, 0);
  assert.equal(result.comparison.peakFrameIndex, 0);
  assert.equal(result.frameDelta.length, 12);
  assert.ok(result.frameDelta.every(frame => frame.identical && frame.meanAbsDelta === 0 && frame.differentPixelRatio === 0));
  assert.equal(result.reference.sha256, createHash('sha256').update(cuts).digest('hex'));
  assert.equal(result.candidate.name, 'candidate.avi');
});

test('视频逐帧比较定位首末分歧帧并汇总原生 BGR 差异', async () => {
  const result = await compareVideoTutorial(cuts, alteredCuts, {
    referenceSource: 'reference.avi',
    candidateSource: 'candidate.avi',
  });
  assert.equal(result.comparison.firstDifferenceFrame, 11);
  assert.equal(result.comparison.lastDifferenceFrame, 11);
  assert.equal(result.comparison.differingFrameCount, 1);
  assert.equal(result.comparison.exactFrameCount, 11);
  assert.equal(result.comparison.peakFrameIndex, 11);
  assert.equal(result.frameDelta[11]!.identical, false);
  assert.ok(result.frameDelta[11]!.meanAbsDelta > 0.1);
  assert.ok(result.frameDelta[11]!.differentPixelRatio > 0.99);
  assert.ok(result.comparison.meanFrameDelta > 0);
  assert.ok(result.comparison.meanDifferentPixelRatio > 0);
});

test('视频逐帧比较区分多个分歧帧的首位与末位', async () => {
  const result = await compareVideoTutorial(cuts, alteredEnds, {
    referenceSource: 'reference.avi',
    candidateSource: 'candidate.avi',
  });
  assert.equal(result.comparison.differingFrameCount, 2);
  assert.equal(result.comparison.firstDifferenceFrame, 0);
  assert.equal(result.comparison.lastDifferenceFrame, 11);
  assert.deepEqual(result.frameDelta.filter(frame => !frame.identical).map(frame => frame.frameIndex), [0, 11]);
});

test('视频逐帧比较保留大帧单像素差异而不四舍五入成精确一致', async () => {
  const [reference, candidate] = await makeSinglePixelDifference();
  const result = await compareVideoTutorial(reference, candidate, {
    referenceSource: 'tiny-reference.avi',
    candidateSource: 'tiny-candidate.avi',
    maxPixels: 2_100_000,
  });
  const frame = result.frameDelta[0];
  assert.equal(frame.identical, false);
  assert.ok(frame.meanAbsDelta > 0);
  assert.ok(frame.differentPixelRatio > 0);
  assert.ok(frame.meanAbsDelta <= frame.differentPixelRatio + 1e-12);
  assert.equal(result.comparison.firstDifferenceFrame, 0);
});

test('视频逐帧比较拒绝帧率、帧数与损坏输入的时间线错配', async () => {
  const options = { referenceSource: 'reference.avi', candidateSource: 'candidate.avi' };
  await assert.rejects(compareVideoTutorial(cuts, differentFps, options), { name: 'VideoTutorialError', kind: 'timeline-mismatch' });
  await assert.rejects(compareVideoTutorial(cuts, motion, options), { name: 'VideoTutorialError', kind: 'timeline-mismatch' });
  await assert.rejects(
    compareVideoTutorial(cuts, Buffer.from('not a video'), options),
    { name: 'VideoTutorialError', kind: 'decode-open' },
  );
});

test('视频逐帧比较同步快照双输入并拒绝非法来源、容量与截止', async () => {
  const mutableReference = new Uint8Array(cuts);
  const mutableCandidate = new Uint8Array(cuts);
  const pending = compareVideoTutorial(mutableReference, mutableCandidate, {
    referenceSource: 'reference.avi',
    candidateSource: 'candidate.avi',
  });
  mutableReference.fill(0);
  mutableCandidate.fill(0);
  const result = await pending;
  assert.equal(result.comparison.exactFrameCount, 12);

  for (const invalid of [
    { referenceSource: ' reference.avi', candidateSource: 'candidate.avi' },
    { referenceSource: 'reference.avi', candidateSource: 'candidate.avi', maxBytes: cuts.length - 1 },
    { referenceSource: 'reference.avi', candidateSource: 'candidate.avi', maxFrames: 11 },
    { referenceSource: 'reference.avi', candidateSource: 'candidate.avi', timeoutMs: 0 },
  ]) {
    await assert.rejects(compareVideoTutorial(cuts, cuts, invalid), /source|byte|frame|timeout/i);
  }
  await assert.rejects(
    compareVideoTutorial(cuts, cuts, { referenceSource: 'reference.avi', candidateSource: 'candidate.avi', timeoutMs: 1 }),
    /timed out|deadline/i,
  );
});

test('视频逐帧比较拒绝伪造来源、缺帧、汇总与帧时间证据', async () => {
  const injection = [
    'import json, os',
    'original = json.dump',
    'def dump(value, *args, **kwargs):',
    '    if isinstance(value, dict) and value.get("schemaVersion") == 1 and "comparison" in value:',
    '        mode = os.environ["DSH_VIDEO_COMPARE_CORRUPT"]',
    '        if mode == "source": value["candidate"]["sha256"] = "0" * 64',
    '        elif mode == "frame-index": value["frameDelta"][1]["frameIndex"] = 0',
    '        elif mode == "missing-frame":',
    '            deltas = value["frameDelta"][:-1]',
    '            value["frameDelta"] = deltas',
    '            differing = [item["frameIndex"] for item in deltas if not item["identical"]]',
    '            peak = max(deltas, key=lambda item: item["meanAbsDelta"])',
    '            comparison = value["comparison"]',
    '            frame_count = value["video"]["frameCount"]',
    '            comparison["exactFrameCount"] = frame_count - len(differing)',
    '            comparison["differingFrameCount"] = len(differing)',
    '            comparison["firstDifferenceFrame"] = differing[0] if differing else None',
    '            comparison["lastDifferenceFrame"] = differing[-1] if differing else None',
    '            comparison["peakFrameDelta"] = peak["meanAbsDelta"]',
    '            comparison["peakFrameIndex"] = peak["frameIndex"]',
    '            comparison["meanFrameDelta"] = sum(item["meanAbsDelta"] for item in deltas) / frame_count',
    '            comparison["meanDifferentPixelRatio"] = sum(item["differentPixelRatio"] for item in deltas) / frame_count',
    '        elif mode == "aggregate": value["comparison"]["exactFrameCount"] += 1',
    '        elif mode == "first-difference": value["comparison"]["firstDifferenceFrame"] = 0',
    '        elif mode == "mean-aggregate": value["comparison"]["meanFrameDelta"] += 0.01',
    '        elif mode == "ratio-aggregate":',
    '            value["frameDelta"][11]["differentPixelRatio"] = 0',
    '            value["comparison"]["meanDifferentPixelRatio"] = 0',
    '        elif mode == "time": value["frameDelta"][0]["timeMs"] += 1',
    '        elif mode == "identity": value["frameDelta"][11]["identical"] = True',
    '        elif mode == "ratio": value["frameDelta"][11]["differentPixelRatio"] = 0',
    '    return original(value, *args, **kwargs)',
    'json.dump = dump',
  ].join('\n');
  for (const mode of [
    'source', 'frame-index', 'missing-frame', 'aggregate', 'first-difference', 'mean-aggregate', 'ratio-aggregate',
    'time', 'identity', 'ratio',
  ]) {
    await withChildInjection(injection, { DSH_VIDEO_COMPARE_CORRUPT: mode }, async () => {
      await assert.rejects(
        compareVideoTutorial(cuts, alteredCuts, { referenceSource: 'reference.avi', candidateSource: 'candidate.avi' }),
        { name: 'VideoTutorialError', kind: 'invalid-output' },
      );
    });
  }
});

test('根入口公开视频教程逐帧比较 API', async () => {
  const publicApi = await import('../src/index.ts');
  assert.equal(typeof publicApi.analyzeVideoTutorial, 'function');
  assert.equal(typeof publicApi.extractVideoTutorialFrames, 'function');
  assert.equal(typeof publicApi.compareVideoTutorial, 'function');
});
