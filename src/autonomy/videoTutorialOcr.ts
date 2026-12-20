import { createHash } from 'node:crypto';
import { readTextImage, type OcrResult } from '../textReader.js';
import { acceptedWords, locatedLinesFromWords, parseFrameLines, type TutorialOcrLine } from './tutorialOcrCore.js';
import {
  extractVideoTutorialFrames,
  VideoTutorialError,
  type VideoTutorialFrameEvidence,
  type VideoTutorialFrameOptions,
  type VideoTutorialFrameSelection,
} from './videoTutorial.js';
import type { WebTutorialDocument, WebTutorialStep } from './webTutorial.js';

const DEFAULT_OCR_TIMEOUT_MS = 60_000;
const MAX_OCR_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_TEXT_TRACKS = 256;
const MAX_TEXT_TRACKS = 1_024;
const DEFAULT_MAX_TRACK_SAMPLES = 4_096;
const MAX_TRACK_SAMPLES = 16_384;
const DEFAULT_MAX_MATCH_DISTANCE = 0.2;

export type VideoTutorialOcrReader = (
  image: Buffer,
  frame: VideoTutorialFrameEvidence,
  signal: AbortSignal,
) => Promise<OcrResult>;

export interface VideoTutorialOcrOptions extends VideoTutorialFrameOptions {
  title?: string;
  lang?: string;
  minConfidence?: number;
  ocrTimeoutMs?: number;
  ocrReader?: VideoTutorialOcrReader;
}

export interface VideoTutorialOcrFrameEvidence {
  frameIndex: number;
  timeMs: number;
  reasons: VideoTutorialFrameEvidence['reasons'];
  width: number;
  height: number;
  sha256: string;
  text: string;
  wordCount: number;
}

export interface VideoTutorialOcrResult {
  schemaVersion: 1;
  source: VideoTutorialFrameSelection['source'];
  document: WebTutorialDocument;
  frames: VideoTutorialOcrFrameEvidence[];
  truncated: false;
}

export type VideoTutorialTextOptions = Omit<VideoTutorialOcrOptions, 'title'> & {
  maxTextTracks?: number;
  maxTrackSamples?: number;
  maxMatchDistance?: number;
};

export interface VideoTutorialTextBBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface VideoTutorialTextObservation {
  frameIndex: number;
  timeMs: number;
  bbox: VideoTutorialTextBBox;
  center: { x: number; y: number };
}

export interface VideoTutorialTextTrack {
  id: string;
  text: string;
  normalizedText: string;
  firstFrame: number;
  lastFrame: number;
  firstTimeMs: number;
  lastTimeMs: number;
  observedDurationMs: number;
  observationCount: number;
  nextAbsentFrame: number | null;
  nextAbsentTimeMs: number | null;
  bbox: VideoTutorialTextBBox;
  startBBox: VideoTutorialTextBBox;
  endBBox: VideoTutorialTextBBox;
  centerDisplacement: number;
  maxCenterStep: number;
  observations: VideoTutorialTextObservation[];
}

export interface VideoTutorialTextTimeline {
  schemaVersion: 1;
  source: VideoTutorialFrameSelection['source'];
  video: VideoTutorialFrameSelection['video'];
  sampling: {
    basis: 'representative-frames';
    selectedFrames: number;
    exactAnimation: false;
    nativeReadPreemptible: false;
  };
  frames: { ocrFrameCount: number; textObservationCount: number };
  tracks: VideoTutorialTextTrack[];
  truncated: false;
}

export class VideoTutorialOcrError extends Error {
  readonly kind: string;

  constructor(kind: string, message: string) {
    super(message);
    this.name = 'VideoTutorialOcrError';
    this.kind = kind;
  }
}

function invalidOptions(message: string): never {
  throw new VideoTutorialOcrError('invalid-options', message);
}

function validateOptions(options: VideoTutorialOcrOptions): {
  title: string;
  lang: string;
  minConfidence: number;
  ocrTimeoutMs: number;
  ocrReader: VideoTutorialOcrReader;
  frameOptions: VideoTutorialFrameOptions;
} {
  if (!options || typeof options !== 'object' || Array.isArray(options)) invalidOptions('video tutorial OCR options are required');
  const allowed = new Set([
    'source', 'timeoutMs', 'maxBytes', 'maxFrames', 'maxDurationMs', 'maxSide', 'maxPixels',
    'maxSelectedFrames', 'maxImageBytes', 'maxTotalImageBytes', 'title', 'lang', 'minConfidence',
    'ocrTimeoutMs', 'ocrReader',
  ]);
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) invalidOptions(`unexpected video tutorial OCR option: ${key}`);
  }
  const title = options.title ?? 'Video tutorial';
  if (typeof title !== 'string' || title.trim() === '' || title.trim() !== title || title.length > 200) {
    invalidOptions('video tutorial OCR title must be trimmed and at most 200 characters');
  }
  const lang = options.lang ?? 'eng';
  if (typeof lang !== 'string' || lang.trim() === '' || lang.trim() !== lang || lang.length > 32 || /[\u0000-\u001f\u007f]/.test(lang)) {
    invalidOptions('video tutorial OCR language must be trimmed and at most 32 printable characters');
  }
  const minConfidence = options.minConfidence ?? 60;
  if (typeof minConfidence !== 'number' || !Number.isFinite(minConfidence) || minConfidence < 0 || minConfidence > 100) {
    invalidOptions('video tutorial OCR minimum confidence must be from 0 to 100');
  }
  const ocrTimeoutMs = options.ocrTimeoutMs ?? DEFAULT_OCR_TIMEOUT_MS;
  if (!Number.isSafeInteger(ocrTimeoutMs) || ocrTimeoutMs < 1 || ocrTimeoutMs > MAX_OCR_TIMEOUT_MS) {
    invalidOptions(`video tutorial OCR timeout must be an integer from 1 to ${MAX_OCR_TIMEOUT_MS}`);
  }
  const ocrReader = options.ocrReader ?? ((image: Buffer, _frame: VideoTutorialFrameEvidence, signal: AbortSignal) =>
    readTextImage(image, lang, signal));
  if (typeof ocrReader !== 'function') invalidOptions('video tutorial OCR reader must be a function');
  const frameOptions: VideoTutorialFrameOptions = { source: options.source };
  for (const key of ['timeoutMs', 'maxBytes', 'maxFrames', 'maxDurationMs', 'maxSide', 'maxPixels', 'maxSelectedFrames', 'maxImageBytes', 'maxTotalImageBytes'] as const) {
    if (options[key] !== undefined) Object.assign(frameOptions, { [key]: options[key] });
  }
  return { title, lang, minConfidence, ocrTimeoutMs, ocrReader, frameOptions };
}

function validateTextOptions(options: VideoTutorialTextOptions): {
  ocr: ReturnType<typeof validateOptions>;
  maxTextTracks: number;
  maxTrackSamples: number;
  maxMatchDistance: number;
} {
  if (!options || typeof options !== 'object' || Array.isArray(options)) invalidOptions('video tutorial text options are required');
  const allowed = new Set([
    'source', 'timeoutMs', 'maxBytes', 'maxFrames', 'maxDurationMs', 'maxSide', 'maxPixels',
    'maxSelectedFrames', 'maxImageBytes', 'maxTotalImageBytes', 'lang', 'minConfidence',
    'ocrTimeoutMs', 'ocrReader', 'maxTextTracks', 'maxTrackSamples', 'maxMatchDistance',
  ]);
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) invalidOptions(`unexpected video tutorial text option: ${key}`);
  }
  const { maxTextTracks, maxTrackSamples, maxMatchDistance, ...ocrOptions } = options;
  const trackLimit = maxTextTracks ?? DEFAULT_MAX_TEXT_TRACKS;
  if (!Number.isSafeInteger(trackLimit) || trackLimit < 1 || trackLimit > MAX_TEXT_TRACKS) {
    invalidOptions(`video tutorial text track limit must be an integer from 1 to ${MAX_TEXT_TRACKS}`);
  }
  const sampleLimit = maxTrackSamples ?? DEFAULT_MAX_TRACK_SAMPLES;
  if (!Number.isSafeInteger(sampleLimit) || sampleLimit < 1 || sampleLimit > MAX_TRACK_SAMPLES) {
    invalidOptions(`video tutorial text sample limit must be an integer from 1 to ${MAX_TRACK_SAMPLES}`);
  }
  const matchDistance = maxMatchDistance ?? DEFAULT_MAX_MATCH_DISTANCE;
  if (typeof matchDistance !== 'number' || !Number.isFinite(matchDistance) ||
      matchDistance <= 0 || matchDistance > 1) {
    invalidOptions('video tutorial text match distance must be finite and in (0, 1]');
  }
  return {
    ocr: validateOptions(ocrOptions),
    maxTextTracks: trackLimit,
    maxTrackSamples: sampleLimit,
    maxMatchDistance: matchDistance,
  };
}

async function ocrWithDeadline(
  reader: VideoTutorialOcrReader,
  image: Buffer,
  frame: VideoTutorialFrameEvidence,
  timeoutMs: number,
): Promise<OcrResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  try {
    return await Promise.race([
      Promise.resolve().then(() => reader(image, frame, controller.signal)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new VideoTutorialOcrError('ocr-timeout', 'video tutorial OCR timed out'));
          controller.abort();
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface ObservedOcrFrame {
  frame: VideoTutorialFrameEvidence;
  words: ReturnType<typeof acceptedWords>;
  lines: TutorialOcrLine[];
  text: string;
}

async function selectCompleteFrames(
  bytes: Uint8Array,
  frameOptions: VideoTutorialFrameOptions,
): Promise<VideoTutorialFrameSelection> {
  let selection: VideoTutorialFrameSelection;
  try {
    selection = await extractVideoTutorialFrames(bytes, frameOptions);
  } catch (error) {
    if (error instanceof VideoTutorialError && error.kind === 'invalid-options') {
      throw new VideoTutorialOcrError('invalid-options', error.message);
    }
    throw error;
  }
  if (selection.frames.analysisTruncated ||
      selection.video.frameCount >= (frameOptions.maxFrames ?? 12_000) ||
      selection.video.durationMs > (frameOptions.maxDurationMs ?? 120_000)) {
    throw new VideoTutorialOcrError('truncated-video', 'video tutorial OCR refuses a video at or beyond an analysis boundary');
  }
  if (selection.selection.truncated) {
    throw new VideoTutorialOcrError('truncated-selection', 'video tutorial OCR refuses an incomplete representative-frame selection');
  }
  return selection;
}

async function observeOcrFrames(
  selection: VideoTutorialFrameSelection,
  validated: ReturnType<typeof validateOptions>,
  allowEmpty: boolean,
): Promise<ObservedOcrFrame[]> {
  const startedAt = performance.now();
  const remainingMs = (): number => validated.ocrTimeoutMs - (performance.now() - startedAt);
  const checkDeadline = (): void => {
    if (remainingMs() <= 0) throw new VideoTutorialOcrError('ocr-timeout', 'video tutorial OCR timed out');
  };
  const context = {
    domain: 'video tutorial OCR',
    fail: (kind: string, message: string): never => {
      throw new VideoTutorialOcrError(kind, message);
    },
  };
  const observations: ObservedOcrFrame[] = [];
  for (const frame of selection.images) {
    checkDeadline();
    const image = Buffer.from(frame.bytes);
    if (image.length === 0 || createHash('sha256').update(image).digest('hex') !== frame.sha256) {
      throw new VideoTutorialOcrError('invalid-frame-evidence', 'video tutorial OCR frame digest mismatch');
    }
    let result: OcrResult;
    try {
      const readerFrame = { ...frame, reasons: [...frame.reasons] };
      result = await ocrWithDeadline(validated.ocrReader, image, readerFrame, remainingMs());
    } catch (error) {
      if (error instanceof VideoTutorialOcrError) throw error;
      throw new VideoTutorialOcrError('ocr-failure', 'video tutorial OCR reader failed');
    }
    checkDeadline();
    const words = acceptedWords(result, validated.minConfidence, context, allowEmpty);
    const lines = locatedLinesFromWords(words, context);
    const text = lines.map(line => line.text).join('\n');
    observations.push({ frame, words, lines, text });
    checkDeadline();
  }
  return observations;
}

export async function parseVideoTutorialOcr(
  bytes: Uint8Array,
  options: VideoTutorialOcrOptions,
): Promise<VideoTutorialOcrResult> {
  const validated = validateOptions(options);
  const selection = await selectCompleteFrames(bytes, validated.frameOptions);
  const observations = await observeOcrFrames(selection, validated, false);
  const context = {
    domain: 'video tutorial OCR',
    fail: (kind: string, message: string): never => {
      throw new VideoTutorialOcrError(kind, message);
    },
  };
  const steps: WebTutorialStep[] = [];
  const evidence: VideoTutorialOcrFrameEvidence[] = [];
  for (const observation of observations) {
    parseFrameLines(observation.lines.map(line => line.text), steps, context);
    const { frame, words, text } = observation;
    evidence.push({
      frameIndex: frame.frameIndex,
      timeMs: frame.timeMs,
      reasons: [...frame.reasons],
      width: frame.width,
      height: frame.height,
      sha256: frame.sha256,
      text,
      wordCount: words.length,
    });
  }
  if (steps.length === 0) {
    throw new VideoTutorialOcrError('no-explicit-steps', 'video tutorial OCR found no explicit numbered tutorial steps');
  }
  return {
    schemaVersion: 1,
    source: { ...selection.source },
    document: { source: selection.source.name, title: validated.title, steps },
    frames: evidence,
    truncated: false,
  };
}

interface TextTrackBuilder {
  id: string;
  text: string;
  normalizedText: string;
  observations: VideoTutorialTextObservation[];
  bbox: VideoTutorialTextBBox;
  maxCenterStep: number;
  lastCenter: { x: number; y: number };
  nextAbsentFrame: number | null;
  nextAbsentTimeMs: number | null;
}

function rounded(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function textCenter(bbox: VideoTutorialTextBBox): { x: number; y: number } {
  return { x: rounded((bbox.x0 + bbox.x1) / 2), y: rounded((bbox.y0 + bbox.y1) / 2) };
}

function unionBBox(left: VideoTutorialTextBBox, right: VideoTutorialTextBBox): VideoTutorialTextBBox {
  return {
    x0: rounded(Math.min(left.x0, right.x0)),
    y0: rounded(Math.min(left.y0, right.y0)),
    x1: rounded(Math.max(left.x1, right.x1)),
    y1: rounded(Math.max(left.y1, right.y1)),
  };
}

function normalizedText(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function finishTextTrack(track: TextTrackBuilder): VideoTutorialTextTrack {
  const first = track.observations[0];
  const last = track.observations[track.observations.length - 1];
  return {
    id: track.id,
    text: track.text,
    normalizedText: track.normalizedText,
    firstFrame: first.frameIndex,
    lastFrame: last.frameIndex,
    firstTimeMs: first.timeMs,
    lastTimeMs: last.timeMs,
    observedDurationMs: rounded(last.timeMs - first.timeMs),
    observationCount: track.observations.length,
    nextAbsentFrame: track.nextAbsentFrame,
    nextAbsentTimeMs: track.nextAbsentTimeMs,
    bbox: { ...track.bbox },
    startBBox: { ...first.bbox },
    endBBox: { ...last.bbox },
    centerDisplacement: rounded(Math.hypot(last.center.x - first.center.x, last.center.y - first.center.y)),
    maxCenterStep: track.maxCenterStep,
    observations: track.observations.map(sample => ({
      frameIndex: sample.frameIndex,
      timeMs: sample.timeMs,
      bbox: { ...sample.bbox },
      center: { ...sample.center },
    })),
  };
}

export async function trackVideoTutorialText(
  bytes: Uint8Array,
  options: VideoTutorialTextOptions,
): Promise<VideoTutorialTextTimeline> {
  const validated = validateTextOptions(options);
  const selection = await selectCompleteFrames(bytes, validated.ocr.frameOptions);
  const observations = await observeOcrFrames(selection, validated.ocr, true);
  const tracks: TextTrackBuilder[] = [];
  let active: TextTrackBuilder[] = [];
  let sampleCount = 0;

  for (const observation of observations) {
    const previousActive = active;
    const matched = new Set<TextTrackBuilder>();
    const lines = [...observation.lines].sort((left, right) =>
      left.bbox.y0 - right.bbox.y0 || left.bbox.x0 - right.bbox.x0 || left.text.localeCompare(right.text));
    for (const line of lines) {
      const key = normalizedText(line.text);
      const bbox: VideoTutorialTextBBox = {
        x0: rounded(line.bbox.x0),
        y0: rounded(line.bbox.y0),
        x1: rounded(line.bbox.x1),
        y1: rounded(line.bbox.y1),
      };
      const center = textCenter(bbox);
      const candidates = active
        .filter(track => !matched.has(track) && track.normalizedText === key)
        .map(track => ({ track, distance: Math.hypot(track.lastCenter.x - center.x, track.lastCenter.y - center.y) }))
        .filter(candidate => candidate.distance <= validated.maxMatchDistance)
        .sort((left, right) => left.distance - right.distance || left.track.id.localeCompare(right.track.id));
      const track = candidates[0]?.track;
      if (sampleCount >= validated.maxTrackSamples) {
        throw new VideoTutorialOcrError('text-sample-limit', 'video tutorial text observation limit exceeded');
      }
      if (track) {
        track.maxCenterStep = Math.max(
          track.maxCenterStep,
          rounded(Math.hypot(track.lastCenter.x - center.x, track.lastCenter.y - center.y)),
        );
        track.lastCenter = center;
        track.bbox = unionBBox(track.bbox, bbox);
        track.observations.push({ frameIndex: observation.frame.frameIndex, timeMs: observation.frame.timeMs, bbox, center });
        matched.add(track);
      } else {
        if (tracks.length >= validated.maxTextTracks) {
          throw new VideoTutorialOcrError('text-track-limit', 'video tutorial text track limit exceeded');
        }
        const created: TextTrackBuilder = {
          id: `text-${tracks.length + 1}`,
          text: line.text,
          normalizedText: key,
          observations: [{ frameIndex: observation.frame.frameIndex, timeMs: observation.frame.timeMs, bbox, center }],
          bbox: { ...bbox },
          maxCenterStep: 0,
          lastCenter: center,
          nextAbsentFrame: null,
          nextAbsentTimeMs: null,
        };
        tracks.push(created);
        matched.add(created);
      }
      sampleCount++;
    }
    for (const track of previousActive) {
      if (matched.has(track)) continue;
      track.nextAbsentFrame = observation.frame.frameIndex;
      track.nextAbsentTimeMs = observation.frame.timeMs;
    }
    active = [...matched];
  }

  const finished = tracks.map(finishTextTrack).sort((left, right) =>
    left.firstFrame - right.firstFrame || left.startBBox.y0 - right.startBBox.y0 ||
    left.startBBox.x0 - right.startBBox.x0 || left.id.localeCompare(right.id));
  return {
    schemaVersion: 1,
    source: { ...selection.source },
    video: { ...selection.video },
    sampling: {
      basis: 'representative-frames',
      selectedFrames: selection.images.length,
      exactAnimation: false,
      nativeReadPreemptible: false,
    },
    frames: { ocrFrameCount: observations.length, textObservationCount: sampleCount },
    tracks: finished,
    truncated: false,
  };
}
