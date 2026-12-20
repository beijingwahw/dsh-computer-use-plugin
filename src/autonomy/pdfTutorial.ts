import { createHash } from 'node:crypto';
import type { DocumentInitParameters, PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderParameters, TextItem } from 'pdfjs-dist/types/src/display/api.js';
import { readTextImage, type OcrResult } from '../textReader.js';
import { acceptedWords, linesFromWords, parseFrameLines } from './tutorialOcrCore.js';
import type { WebTutorialDocument, WebTutorialField, WebTutorialStep } from './webTutorial.js';

const PDFJS_MODULE = 'pdfjs-dist/legacy/build/pdf.mjs';
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_OCR_TIMEOUT_MS = 60_000;
const MAX_PDF_BYTES = 16 * 1024 * 1024;
const MAX_PAGES = 128;
const MAX_OCR_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_OCR_TOTAL_IMAGE_BYTES = 64 * 1024 * 1024;
const MAX_OCR_SIDE = 8_192;
const MAX_OCR_PIXELS = 32_000_000;
const DEFAULT_RENDER_SCALE = 2;
const DEFAULT_OCR_MAX_SIDE = 4_096;
const DEFAULT_OCR_MAX_PIXELS = 16_000_000;
const MAX_TEXT_ITEMS = 200_000;
const MAX_TEXT_CHARS = 1_048_576;
const MAX_LINE_CHARS = 2_000;
const MAX_FIELDS = 32;
const MAX_FORM_FIELDS = 512;
const MAX_FORM_WIDGETS = 4_096;
const MAX_FORM_FIELD_NAME_CHARS = 128;
const MAX_FORM_FIELD_LABEL_CHARS = 500;
const MAX_FORM_OPTIONS = 256;
const MAX_FORM_OPTION_CHARS = 500;
const MAX_FORM_OPTION_TOTAL_CHARS = 65_536;

export interface PdfTutorialParseOptions {
  source: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxPages?: number;
}

export interface PdfTutorialOcrPageEvidence {
  page: number;
  width: number;
  height: number;
  sha256: string;
  text: string;
  wordCount: number;
}

export interface PdfTutorialOcrResult {
  schemaVersion: 1;
  source: string;
  document: WebTutorialDocument;
  pages: PdfTutorialOcrPageEvidence[];
  truncated: false;
}

export type PdfTutorialOcrReader = (
  image: Buffer,
  page: PdfTutorialOcrPageEvidence,
  signal: AbortSignal,
) => Promise<OcrResult>;

export interface PdfTutorialOcrOptions extends PdfTutorialParseOptions {
  title?: string;
  lang?: string;
  minConfidence?: number;
  renderScale?: number;
  maxSide?: number;
  maxPixels?: number;
  maxImageBytes?: number;
  maxTotalImageBytes?: number;
  ocrReader?: PdfTutorialOcrReader;
}

export interface PdfTutorialFormOptions extends PdfTutorialParseOptions {
  maxFields?: number;
  maxWidgets?: number;
}

export type PdfTutorialFormFieldType =
  | 'text'
  | 'password'
  | 'checkbox'
  | 'radio'
  | 'button'
  | 'combobox'
  | 'listbox'
  | 'signature';

export interface PdfTutorialFormWidget {
  page: number;
  rect: [number, number, number, number];
  hidden: boolean;
}

export interface PdfTutorialFormOption {
  value: string;
  label: string;
}

export interface PdfTutorialFormField {
  name: string;
  label: string;
  type: PdfTutorialFormFieldType;
  required: boolean;
  readOnly: boolean;
  widgets: PdfTutorialFormWidget[];
  options?: PdfTutorialFormOption[];
  exportValues?: string[];
}

export interface PdfTutorialForm {
  schemaVersion: 1;
  source: string;
  fields: PdfTutorialFormField[];
  truncated: false;
}

type PdfModule = {
  getDocument(options: DocumentInitParameters): PDFDocumentLoadingTask;
};

class PdfTutorialError extends Error {}

export class PdfTutorialOcrError extends PdfTutorialError {
  readonly kind: string;

  constructor(kind: string, message: string) {
    super(message);
    this.name = 'PdfTutorialOcrError';
    this.kind = kind;
  }
}

interface ValidatedPdfOcrOptions extends ValidatedPdfOptions {
  title?: string;
  lang: string;
  minConfidence: number;
  renderScale: number;
  maxSide: number;
  maxPixels: number;
  maxImageBytes: number;
  maxTotalImageBytes: number;
  ocrReader: PdfTutorialOcrReader;
}

function boundedInteger(value: number | undefined, fallback: number, maximum: number, label: string): number {
  const actual = value ?? fallback;
  if (!Number.isSafeInteger(actual) || actual < 1 || actual > maximum) {
    throw new PdfTutorialError(`PDF tutorial ${label} must be an integer from 1 to ${maximum}`);
  }
  return actual;
}

function sourceIdentity(value: string): string {
  if (typeof value !== 'string' || value.trim() === '' || value.trim() !== value || value.length > 128) {
    throw new PdfTutorialError('PDF tutorial source must be trimmed and at most 128 characters');
  }
  return value;
}

async function deadline<T>(work: Promise<T>, timeoutMs: number, cancel: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          cancel();
          reject(new PdfTutorialError('PDF tutorial parsing timed out'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function pdfText(pdf: PDFDocumentProxy, signal: AbortSignal, checkDeadline: () => void): Promise<string[]> {
  const lines: string[] = [];
  let line = '';
  let lineY: number | undefined;
  let items = 0;
  let chars = 0;
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    signal.throwIfAborted();
    checkDeadline();
    const page = await pdf.getPage(pageNumber);
    try {
      const content = await page.getTextContent({ includeMarkedContent: false, disableNormalization: false });
      checkDeadline();
      for (const item of content.items) {
        signal.throwIfAborted();
        checkDeadline();
        if (!('str' in item) || typeof item.str !== 'string') continue;
        items++;
        chars += item.str.length;
        if (items > MAX_TEXT_ITEMS) throw new PdfTutorialError('PDF tutorial text item limit exceeded');
        if (chars > MAX_TEXT_CHARS) throw new PdfTutorialError('PDF tutorial text character limit exceeded');
        if (item.str === '') continue;
        line += item.str;
        if (line.length > MAX_LINE_CHARS) throw new PdfTutorialError('PDF tutorial text line limit exceeded');
        const y = item.transform?.[5];
        if (lineY !== undefined && typeof y === 'number' && Math.abs(y - lineY) > Math.max(1, item.height * 0.5)) {
          line = line.slice(0, -item.str.length);
          lines.push(line);
          line = item.str;
        }
        lineY = y;
        if ((item as TextItem).hasEOL) {
          lines.push(line);
          line = '';
          lineY = undefined;
        }
      }
      if (line !== '') {
        lines.push(line);
        line = '';
      }
    } finally {
      page.cleanup();
    }
  }
  return lines;
}

function quotedTargets(instruction: string): string[] {
  const targets = new Set<string>();
  const pattern = /“([^”]+)”|「([^」]+)」|"([^"\r\n]+)"|'([^'\r\n]+)'/g;
  for (const match of instruction.matchAll(pattern)) {
    const target = (match[1] ?? match[2] ?? match[3] ?? match[4]).replace(/\s+/g, ' ').trim();
    if (target === '' || target.includes('{{')) continue;
    targets.add(target);
    if (targets.size > 16) throw new PdfTutorialError('PDF tutorial target limit 16 exceeded');
  }
  return [...targets];
}

function tutorialFields(instruction: string, targets: readonly string[]): WebTutorialField[] {
  const fields: WebTutorialField[] = [];
  const names = new Set<string>();
  for (const match of instruction.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
    const name = match[1];
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) {
      throw new PdfTutorialError('PDF tutorial placeholder name is invalid');
    }
    if (names.has(name)) continue;
    names.add(name);
    if (fields.length >= MAX_FIELDS) throw new PdfTutorialError('PDF tutorial field limit 32 exceeded');
    const placeholder = match[0];
    const offset = match.index ?? 0;
    const required = instruction.slice(Math.max(0, offset - 1), offset) === '*' ||
      instruction.slice(offset + placeholder.length, offset + placeholder.length + 1) === '*';
    fields.push({ name, label: targets[0] ?? name, required });
  }
  const remainder = instruction.replace(/\{\{\s*[^{}]+?\}\}/g, '');
  if (remainder.includes('{{') || remainder.includes('}}')) {
    throw new PdfTutorialError('PDF tutorial placeholder is malformed');
  }
  return fields;
}

function stepsFromLines(lines: readonly string[]): WebTutorialStep[] {
  const steps: WebTutorialStep[] = [];
  let expected = 1;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (line === '') continue;
    const marker = /^(?:step\s+)?(\d{1,3})(?:\s*[.)、]|\s*[:：])\s*(.*)$/i.exec(line);
    if (!marker) {
      if (steps.length === 0) throw new PdfTutorialError('PDF tutorial must start with step 1');
      const current = steps[steps.length - 1];
      const instruction = `${current.instruction} ${line}`;
      if (instruction.length > 500) throw new PdfTutorialError('PDF tutorial instruction exceeds 500 characters');
      const targets = quotedTargets(instruction);
      steps[steps.length - 1] = { ...current, instruction, targets, fields: tutorialFields(instruction, targets) };
      continue;
    }
    const number = Number(marker[1]);
    if (number !== expected) throw new PdfTutorialError('PDF tutorial steps must be unique and consecutive from 1');
    if (steps.length >= 128) throw new PdfTutorialError('PDF tutorial step limit 128 exceeded');
    const instruction = marker[2].trim();
    if (instruction === '') throw new PdfTutorialError('PDF tutorial step instruction is empty');
    if (instruction.length > 500) throw new PdfTutorialError('PDF tutorial instruction exceeds 500 characters');
    const targets = quotedTargets(instruction);
    steps.push({ stepId: `step-${number}`, instruction, fields: tutorialFields(instruction, targets), targets });
    expected++;
  }
  if (steps.length === 0) throw new PdfTutorialError('PDF tutorial has no extractable text steps');
  return steps;
}

interface ValidatedPdfOptions {
  source: string;
  timeoutMs: number;
  maxBytes: number;
  maxPages: number;
}

function validatePdfOptions(options: PdfTutorialParseOptions): ValidatedPdfOptions {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new PdfTutorialError('PDF tutorial options are required');
  }
  return {
    source: sourceIdentity(options.source),
    timeoutMs: boundedInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS, 60_000, 'timeout'),
    maxBytes: boundedInteger(options.maxBytes, MAX_PDF_BYTES, MAX_PDF_BYTES, 'byte limit'),
    maxPages: boundedInteger(options.maxPages, MAX_PAGES, MAX_PAGES, 'page limit'),
  };
}

function validatePdfOcrOptions(options: PdfTutorialOcrOptions): ValidatedPdfOcrOptions {
  const fail = (message: string): never => {
    throw new PdfTutorialOcrError('invalid-options', message);
  };
  if (!options || typeof options !== 'object' || Array.isArray(options)) fail('PDF tutorial OCR options are required');
  const allowed = new Set([
    'source', 'timeoutMs', 'maxBytes', 'maxPages', 'title', 'lang', 'minConfidence', 'renderScale',
    'maxSide', 'maxPixels', 'maxImageBytes', 'maxTotalImageBytes', 'ocrReader',
  ]);
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) fail(`unexpected PDF tutorial OCR option: ${key}`);
  }
  let pdfOptions: ValidatedPdfOptions;
  try {
    pdfOptions = validatePdfOptions({
      source: options.source,
      timeoutMs: options.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS,
      maxBytes: options.maxBytes,
      maxPages: options.maxPages,
    });
  } catch {
    throw new PdfTutorialOcrError('invalid-options', 'PDF tutorial OCR source, timeout, byte limit or page limit is invalid');
  }
  let title: string | undefined;
  if (options.title !== undefined) {
    if (typeof options.title !== 'string' || options.title.trim() === '' || options.title.trim() !== options.title || options.title.length > 200) {
      fail('PDF tutorial OCR title must be trimmed and at most 200 characters');
    }
    title = options.title;
  }
  const lang = options.lang ?? 'eng';
  if (typeof lang !== 'string' || lang.trim() === '' || lang.trim() !== lang || lang.length > 32 || /[\u0000-\u001f\u007f]/.test(lang)) {
    fail('PDF tutorial OCR language must be trimmed and at most 32 printable characters');
  }
  const minConfidence = options.minConfidence ?? 60;
  if (typeof minConfidence !== 'number' || !Number.isFinite(minConfidence) || minConfidence < 0 || minConfidence > 100) {
    fail('PDF tutorial OCR minimum confidence must be from 0 to 100');
  }
  const renderScale = options.renderScale ?? DEFAULT_RENDER_SCALE;
  if (typeof renderScale !== 'number' || !Number.isFinite(renderScale) || renderScale <= 0 || renderScale > 16) {
    fail('PDF tutorial OCR render scale must be greater than 0 and at most 16');
  }
  const integerOption = (value: number | undefined, fallback: number, maximum: number, label: string): number => {
    const actual = value ?? fallback;
    if (!Number.isSafeInteger(actual) || actual < 1 || actual > maximum) {
      fail(`PDF tutorial OCR ${label} must be an integer from 1 to ${maximum}`);
    }
    return actual;
  };
  const ocrReader = options.ocrReader ?? ((image: Buffer, _page: PdfTutorialOcrPageEvidence, signal: AbortSignal) =>
    readTextImage(image, lang, signal));
  if (typeof ocrReader !== 'function') fail('PDF tutorial OCR reader must be a function');
  return {
    ...pdfOptions,
    title,
    lang,
    minConfidence,
    renderScale,
    maxSide: integerOption(options.maxSide, DEFAULT_OCR_MAX_SIDE, MAX_OCR_SIDE, 'maximum side'),
    maxPixels: integerOption(options.maxPixels, DEFAULT_OCR_MAX_PIXELS, MAX_OCR_PIXELS, 'maximum pixels'),
    maxImageBytes: integerOption(options.maxImageBytes, MAX_OCR_IMAGE_BYTES, MAX_OCR_IMAGE_BYTES, 'image byte limit'),
    maxTotalImageBytes: integerOption(options.maxTotalImageBytes, MAX_OCR_TOTAL_IMAGE_BYTES, MAX_OCR_TOTAL_IMAGE_BYTES, 'total image byte limit'),
    ocrReader,
  };
}

async function withPdfDocument<T>(
  bytes: Uint8Array,
  options: ValidatedPdfOptions,
  use: (pdf: PDFDocumentProxy, signal: AbortSignal, checkDeadline: () => void) => Promise<T>,
): Promise<T> {
  if (!(bytes instanceof Uint8Array)) throw new PdfTutorialError('PDF tutorial bytes must be a Uint8Array');
  if (bytes.length === 0) throw new PdfTutorialError('PDF tutorial bytes are empty');
  if (bytes.length > options.maxBytes) throw new PdfTutorialError('PDF tutorial byte limit exceeded');
  const header = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 1024))).toString('latin1');
  if (!header.includes('%PDF-')) throw new PdfTutorialError('PDF tutorial input is not a PDF');
  const tail = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 1024))).toString('latin1');
  if (!tail.includes('%%EOF')) throw new PdfTutorialError('PDF tutorial is truncated or has no EOF marker');
  if (/\/Encrypt\s+\d+\s+\d+\s+R\b/.test(tail)) throw new PdfTutorialError('encrypted PDF tutorials are not supported');
  const data = Uint8Array.from(bytes);
  const controller = new AbortController();
  const startedAt = performance.now();
  const checkDeadline = () => {
    if (performance.now() - startedAt >= options.timeoutMs) {
      throw new PdfTutorialError('PDF tutorial parsing timed out');
    }
  };
  let loadingTask: PDFDocumentLoadingTask | undefined;
  try {
    const work = (async (): Promise<T> => {
      // PDF.js ships runtime ESM without a matching subpath TypeScript declaration.
      const pdfjs = await import(PDFJS_MODULE) as PdfModule;
      controller.signal.throwIfAborted();
      checkDeadline();
      loadingTask = pdfjs.getDocument({
        data,
        isEvalSupported: false,
        useSystemFonts: false,
        disableFontFace: true,
        fontExtraProperties: false,
        verbosity: 0,
      });
      loadingTask.onPassword = () => {
        throw new PdfTutorialError('encrypted PDF tutorials are not supported');
      };
      const pdf = await loadingTask.promise;
      try {
        controller.signal.throwIfAborted();
        checkDeadline();
        if (pdf.numPages < 1 || pdf.numPages > options.maxPages) {
          throw new PdfTutorialError('PDF tutorial page limit exceeded');
        }
        return await use(pdf, controller.signal, checkDeadline);
      } finally {
        void pdf.destroy().catch(() => {});
      }
    })();
    return await deadline(work, options.timeoutMs, () => {
      controller.abort(new PdfTutorialError('PDF tutorial parsing timed out'));
      void loadingTask?.destroy().catch(() => {});
    });
  } catch (error) {
    if (error instanceof PdfTutorialError) throw error;
    if (error instanceof Error && error.name === 'PasswordException') {
      throw new PdfTutorialError('encrypted PDF tutorials are not supported');
    }
    throw new PdfTutorialError('PDF tutorial could not be parsed safely');
  } finally {
    if (loadingTask !== undefined) void loadingTask.destroy().catch(() => {});
  }
}

export async function parsePdfTutorial(
  bytes: Uint8Array,
  options: PdfTutorialParseOptions,
): Promise<WebTutorialDocument> {
  const validated = validatePdfOptions(options);
  return withPdfDocument(bytes, validated, async (pdf, signal, checkDeadline) => {
    const lines = await pdfText(pdf, signal, checkDeadline);
    const info = (await pdf.getMetadata()).info as { Title?: unknown } | undefined;
    checkDeadline();
    const titleValue = info?.Title;
    const title = typeof titleValue === 'string' && titleValue.trim() !== ''
      ? titleValue.replace(/\s+/g, ' ').trim().slice(0, 200)
      : 'PDF tutorial';
    checkDeadline();
    return { source: validated.source, title, steps: stepsFromLines(lines) };
  });
}

async function renderPdfPageImage(
  page: PDFPageProxy,
  pageNumber: number,
  options: ValidatedPdfOcrOptions,
  signal: AbortSignal,
  checkDeadline: () => void,
): Promise<{ image: Buffer; evidence: PdfTutorialOcrPageEvidence }> {
  signal.throwIfAborted();
  checkDeadline();
  const base = page.getViewport({ scale: 1 });
  const baseWidth = base.width;
  const baseHeight = base.height;
  if (!Number.isFinite(baseWidth) || !Number.isFinite(baseHeight) || baseWidth <= 0 || baseHeight <= 0) {
    throw new PdfTutorialOcrError('invalid-page-geometry', 'PDF tutorial OCR page geometry is malformed');
  }
  const scale = Math.min(
    options.renderScale,
    options.maxSide / Math.max(baseWidth, baseHeight),
    Math.sqrt(options.maxPixels / (baseWidth * baseHeight)),
  );
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new PdfTutorialOcrError('invalid-page-geometry', 'PDF tutorial OCR page cannot be rendered within its limits');
  }
  const width = Math.max(1, Math.floor(baseWidth * scale));
  const height = Math.max(1, Math.floor(baseHeight * scale));
  const viewport = page.getViewport({ scale: Math.min(width / baseWidth, height / baseHeight) });
  const outputWidth = Math.max(1, Math.floor(viewport.width));
  const outputHeight = Math.max(1, Math.floor(viewport.height));
  const { createCanvas } = await import('@napi-rs/canvas');
  signal.throwIfAborted();
  checkDeadline();
  const canvas = createCanvas(outputWidth, outputHeight);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, outputWidth, outputHeight);
  try {
    const render = {
      canvas: null,
      canvasContext: context,
      viewport,
      background: 'rgb(255, 255, 255)',
      intent: 'display',
    } as unknown as RenderParameters;
    await page.render(render).promise;
    signal.throwIfAborted();
    checkDeadline();
    const image = await canvas.encode('png');
    signal.throwIfAborted();
    checkDeadline();
    if (image.length === 0 || image.length > options.maxImageBytes) {
      throw new PdfTutorialOcrError('image-byte-limit', 'PDF tutorial OCR page image exceeds its byte limit');
    }
    if (image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
      throw new PdfTutorialOcrError('invalid-page-image', 'PDF tutorial OCR page renderer did not produce a PNG');
    }
    return {
      image,
      evidence: {
        page: pageNumber,
        width: outputWidth,
        height: outputHeight,
        sha256: createHash('sha256').update(image).digest('hex'),
        text: '',
        wordCount: 0,
      },
    };
  } catch (error) {
    signal.throwIfAborted();
    checkDeadline();
    if (error instanceof PdfTutorialOcrError) throw error;
    throw new PdfTutorialOcrError('render-failure', 'PDF tutorial OCR page could not be rendered safely');
  }
}

async function readPdfPageOcr(
  reader: PdfTutorialOcrReader,
  image: Buffer,
  evidence: PdfTutorialOcrPageEvidence,
  signal: AbortSignal,
): Promise<OcrResult> {
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<OcrResult>((resolve, reject) => {
      onAbort = () => reject(new PdfTutorialOcrError('timeout', 'PDF tutorial OCR timed out'));
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      else Promise.resolve().then(() => reader(image, { ...evidence }, signal)).then(resolve, reject);
    });
  } catch (error) {
    if (signal.aborted) throw new PdfTutorialOcrError('timeout', 'PDF tutorial OCR timed out');
    if (error instanceof PdfTutorialOcrError) throw error;
    throw new PdfTutorialOcrError('ocr-failure', 'PDF tutorial OCR reader failed');
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
  }
}

export async function parsePdfTutorialOcr(
  bytes: Uint8Array,
  options: PdfTutorialOcrOptions,
): Promise<PdfTutorialOcrResult> {
  const validated = validatePdfOcrOptions(options);
  try {
    return await withPdfDocument(bytes, validated, async (pdf, signal, checkDeadline) => {
      const info = (await pdf.getMetadata()).info as { Title?: unknown } | undefined;
      checkDeadline();
      const metadataTitle = typeof info?.Title === 'string' ? info.Title.replace(/\s+/g, ' ').trim() : '';
      const title = validated.title ?? (metadataTitle === '' ? 'PDF tutorial' : metadataTitle.slice(0, 200));
      const context = {
        domain: 'PDF tutorial OCR',
        fail: (kind: string, message: string): never => {
          throw new PdfTutorialOcrError(kind, message);
        },
      };
      const steps: WebTutorialStep[] = [];
      const pages: PdfTutorialOcrPageEvidence[] = [];
      let totalImageBytes = 0;
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        signal.throwIfAborted();
        checkDeadline();
        const page = await pdf.getPage(pageNumber);
        try {
          const { image, evidence } = await renderPdfPageImage(page, pageNumber, validated, signal, checkDeadline);
          totalImageBytes += image.length;
          if (totalImageBytes > validated.maxTotalImageBytes) {
            throw new PdfTutorialOcrError('total-image-byte-limit', 'PDF tutorial OCR total image byte limit exceeded');
          }
          const result = await readPdfPageOcr(validated.ocrReader, image, evidence, signal);
          signal.throwIfAborted();
          checkDeadline();
          const words = acceptedWords(result, validated.minConfidence, context);
          const lines = linesFromWords(words, context);
          const hasSteps = parseFrameLines(lines, steps, context);
          if (!hasSteps && steps.length > 0) {
            throw new PdfTutorialOcrError('ambiguous-continuation', 'PDF tutorial OCR refuses unmarked continuation or UI text');
          }
          evidence.text = lines.join('\n');
          evidence.wordCount = words.length;
          pages.push(evidence);
        } finally {
          page.cleanup();
        }
      }
      if (steps.length === 0) {
        throw new PdfTutorialOcrError('no-explicit-steps', 'PDF tutorial OCR found no explicit numbered tutorial steps');
      }
      checkDeadline();
      return {
        schemaVersion: 1,
        source: validated.source,
        document: { source: validated.source, title, steps },
        pages,
        truncated: false,
      };
    });
  } catch (error) {
    if (error instanceof PdfTutorialOcrError) throw error;
    if (error instanceof PdfTutorialError) {
      if (/timed out/i.test(error.message)) throw new PdfTutorialOcrError('timeout', 'PDF tutorial OCR timed out');
      throw new PdfTutorialOcrError('pdf-error', error.message);
    }
    throw new PdfTutorialOcrError('pdf-error', 'PDF tutorial OCR could not be parsed safely');
  }
}
function formText(value: unknown, label: string, maxChars: number): string {
  if (typeof value !== 'string') throw new PdfTutorialError(`PDF form ${label} must be a string`);
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length > maxChars) throw new PdfTutorialError(`PDF form ${label} exceeds ${maxChars} characters`);
  return text;
}

function formRect(value: unknown): [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4 ||
      !value.every(coordinate => typeof coordinate === 'number' && Number.isFinite(coordinate))) {
    throw new PdfTutorialError('PDF form widget rectangle is malformed');
  }
  const rect: [number, number, number, number] = [value[0], value[1], value[2], value[3]];
  if (rect[2] <= rect[0] || rect[3] <= rect[1]) {
    throw new PdfTutorialError('PDF form widget rectangle must have positive area');
  }
  return rect;
}

function formFieldType(annotation: Record<string, unknown>): PdfTutorialFormFieldType {
  if (annotation.fieldType === 'Tx') return annotation.password === true ? 'password' : 'text';
  if (annotation.fieldType === 'Ch') return annotation.combo === true ? 'combobox' : 'listbox';
  if (annotation.fieldType === 'Btn') {
    if (annotation.checkBox === true) return 'checkbox';
    if (annotation.radioButton === true) return 'radio';
    return 'button';
  }
  if (annotation.fieldType === 'Sig') return 'signature';
  throw new PdfTutorialError('PDF form field type is unsupported');
}

function formOptions(value: unknown): PdfTutorialFormOption[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new PdfTutorialError('PDF form field options are malformed');
  if (value.length > MAX_FORM_OPTIONS) throw new PdfTutorialError('PDF form field option limit exceeded');
  const options: PdfTutorialFormOption[] = [];
  let chars = 0;
  for (const raw of value) {
    let optionValue: unknown;
    let optionLabel: unknown;
    if (typeof raw === 'string') {
      optionValue = raw;
      optionLabel = raw;
    } else if (raw && typeof raw === 'object') {
      const record = raw as Record<string, unknown>;
      optionValue = record.exportValue;
      optionLabel = record.displayValue;
    } else {
      throw new PdfTutorialError('PDF form field option is malformed');
    }
    const normalizedValue = formText(optionValue, 'option value', MAX_FORM_OPTION_CHARS);
    const normalizedLabel = formText(optionLabel, 'option label', MAX_FORM_OPTION_CHARS);
    if (normalizedValue === '' || normalizedLabel === '') {
      throw new PdfTutorialError('PDF form field option value and label must be non-empty');
    }
    chars += normalizedValue.length + normalizedLabel.length;
    if (chars > MAX_FORM_OPTION_TOTAL_CHARS) {
      throw new PdfTutorialError('PDF form field option character limit exceeded');
    }
    options.push({ value: normalizedValue, label: normalizedLabel });
  }
  return options;
}

function formExportValues(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const normalized = formText(value, 'export value', MAX_FORM_OPTION_CHARS);
    if (normalized === '') throw new PdfTutorialError('PDF form field export value must be non-empty');
    return [normalized];
  }
  if (!Array.isArray(value)) throw new PdfTutorialError('PDF form field export values are malformed');
  if (value.length > MAX_FORM_OPTIONS) throw new PdfTutorialError('PDF form field export value limit exceeded');
  const values: string[] = [];
  for (const raw of value) {
    const normalized = formText(raw, 'export value', MAX_FORM_OPTION_CHARS);
    if (normalized === '') throw new PdfTutorialError('PDF form field export value must be non-empty');
    if (!values.includes(normalized)) values.push(normalized);
  }
  return values;
}

async function formFieldObjects(
  pdf: PDFDocumentProxy,
  signal: AbortSignal,
  checkDeadline: () => void,
): Promise<Map<string, Record<string, unknown>>> {
  signal.throwIfAborted();
  checkDeadline();
  const raw = await pdf.getFieldObjects();
  signal.throwIfAborted();
  checkDeadline();
  const objects = new Map<string, Record<string, unknown>>();
  if (raw === null) return objects;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PdfTutorialError('PDF form field object table is malformed');
  }
  for (const list of Object.values(raw)) {
    if (!Array.isArray(list)) throw new PdfTutorialError('PDF form field object group is malformed');
    for (const item of list) {
      if (!item || typeof item !== 'object' || typeof (item as Record<string, unknown>).id !== 'string') {
        throw new PdfTutorialError('PDF form field object is malformed');
      }
      const record = item as Record<string, unknown>;
      objects.set(record.id as string, record);
    }
  }
  return objects;
}

export async function parsePdfTutorialForm(
  bytes: Uint8Array,
  options: PdfTutorialFormOptions,
): Promise<PdfTutorialForm> {
  const validated = validatePdfOptions(options);
  const maxFields = boundedInteger(options.maxFields, MAX_FORM_FIELDS, MAX_FORM_FIELDS, 'field limit');
  const maxWidgets = boundedInteger(options.maxWidgets, MAX_FORM_WIDGETS, MAX_FORM_WIDGETS, 'widget limit');
  return withPdfDocument(bytes, validated, async (pdf, signal, checkDeadline) => {
    const fieldObjects = await formFieldObjects(pdf, signal, checkDeadline);
    const fields = new Map<string, PdfTutorialFormField>();
    let widgetCount = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      signal.throwIfAborted();
      checkDeadline();
      const page = await pdf.getPage(pageNumber);
      try {
        const annotations = await page.getAnnotations({ intent: 'display' });
        signal.throwIfAborted();
        checkDeadline();
        if (!Array.isArray(annotations)) throw new PdfTutorialError('PDF form annotations are malformed');
        for (const raw of annotations) {
          signal.throwIfAborted();
          checkDeadline();
          if (!raw || typeof raw !== 'object') throw new PdfTutorialError('PDF form annotation is malformed');
          const annotation = raw as Record<string, unknown>;
          if (annotation.subtype !== 'Widget') continue;
          widgetCount++;
          if (widgetCount > maxWidgets) throw new PdfTutorialError('PDF form widget limit exceeded');
          const name = formText(annotation.fieldName, 'field name', MAX_FORM_FIELD_NAME_CHARS);
          if (name === '') throw new PdfTutorialError('PDF form field name must be non-empty');
          const type = formFieldType(annotation);
          const required = annotation.required === true;
          const readOnly = annotation.readOnly === true;
          const widget: PdfTutorialFormWidget = {
            page: pageNumber,
            rect: formRect(annotation.rect),
            hidden: annotation.hidden === true,
          };
          const tooltip = typeof annotation.alternativeText === 'string'
            ? formText(annotation.alternativeText, 'field label', MAX_FORM_FIELD_LABEL_CHARS)
            : '';
          const label = tooltip || name;
          const fieldObject = typeof annotation.id === 'string' ? fieldObjects.get(annotation.id) : undefined;
          const options = type === 'combobox' || type === 'listbox'
            ? formOptions(annotation.options ?? fieldObject?.items)
            : undefined;
          const exportValues = type === 'checkbox' || type === 'radio'
            ? formExportValues(fieldObject?.exportValues)
            : undefined;
          const existing = fields.get(name);
          if (!existing) {
            if (fields.size >= maxFields) throw new PdfTutorialError('PDF form field limit exceeded');
            const field: PdfTutorialFormField = { name, label, type, required, readOnly, widgets: [widget] };
            if (options !== undefined) field.options = options;
            if (exportValues !== undefined) field.exportValues = exportValues;
            fields.set(name, field);
            continue;
          }
          if (existing.type !== type || existing.required !== required || existing.readOnly !== readOnly) {
            throw new PdfTutorialError('PDF form field widgets have conflicting metadata');
          }
          if (existing.label !== name && label !== name && existing.label !== label) {
            throw new PdfTutorialError('PDF form field widgets have conflicting labels');
          }
          if (existing.label === name && label !== name) existing.label = label;
          existing.widgets.push(widget);
          if (options !== undefined) {
            if (existing.options === undefined) existing.options = options;
            else if (JSON.stringify(existing.options) !== JSON.stringify(options)) {
              throw new PdfTutorialError('PDF form field widgets have conflicting options');
            }
          }
          if (exportValues !== undefined) {
            const merged = existing.exportValues ? [...existing.exportValues] : [];
            for (const value of exportValues) if (!merged.includes(value)) merged.push(value);
            existing.exportValues = merged;
          }
        }
      } finally {
        page.cleanup();
      }
    }
    if (fields.size === 0) throw new PdfTutorialError('PDF form has no fillable fields');
    return { schemaVersion: 1, source: validated.source, fields: [...fields.values()], truncated: false };
  });
}
