import { stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface TessLine {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

interface Word extends TessLine { confidence?: number }
interface Block { paragraphs?: Array<{ lines?: Array<{ words?: Word[] }> }> }

// The repository's minimal tesseract.js declaration omits the v7 blocks API.
interface BenchWorker {
  recognize(png: Buffer, options: object, output: { blocks: true; text: false }):
    Promise<{ data: { blocks?: Block[] | null } }>;
  terminate(): Promise<void>;
}

const langPath = join(import.meta.dirname, '..', '..');
let worker: BenchWorker | undefined;

async function startWorker(): Promise<BenchWorker> {
  const model = await stat(join(langPath, 'eng.traineddata'));
  if (!model.isFile() || !model.size) throw new Error('Local OCR model eng.traineddata is empty or invalid');
  const { createWorker } = await import('tesseract.js');
  const create = createWorker as unknown as (language: string, engine: number, options: {
    langPath: string; gzip: false; cacheMethod: 'none'; errorHandler: (error: unknown) => void;
  }) => Promise<BenchWorker>;
  // Tesseract reports initialization errors through the handler and recognition
  // errors through both the handler and the individual job promise.
  return new Promise((resolve, reject) => {
    create('eng', 1, { langPath, gzip: false, cacheMethod: 'none', errorHandler: reject }).then(resolve, reject);
  });
}

// A worker handles one image at a time. Queue disposal behind pending frames,
// and allow the next frame to start a new worker after a failed operation.
let idle = Promise.resolve();
function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const result = idle.then(operation);
  idle = result.then(() => undefined, () => undefined);
  return result;
}

async function stopWorker(): Promise<void> {
  const current = worker;
  worker = undefined;
  await current?.terminate();
}

export function disposeOcr(): Promise<void> {
  return serialized(stopWorker);
}

// Prepare the offline model while the fixture starts, without observing or
// caching any pixels. Concurrent callers share the same serialized worker.
export function prepareOcr(): Promise<void> {
  return serialized(async () => { worker ??= await startWorker(); });
}

export function ocrWordLines(png: Buffer): Promise<Word[][]> {
  return serialized(async () => {
    worker ??= await startWorker();
    try {
      const { data } = await worker.recognize(png, {}, { blocks: true, text: false });
      const lines: Word[][] = [];
      for (const block of data.blocks ?? []) {
        for (const paragraph of block.paragraphs ?? []) {
          for (const line of paragraph.lines ?? []) {
            if (line.words?.length) lines.push(line.words);
          }
        }
      }
      return lines;
    } catch (error) {
      await stopWorker();
      throw error;
    }
  });
}

export async function ocrLines(png: Buffer): Promise<TessLine[]> {
  const lines: TessLine[] = [];
  for (const words of await ocrWordLines(png)) {
    const text = words.map(w => w.text).join(' ').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    lines.push({ text, bbox: {
      x0: Math.min(...words.map(w => w.bbox.x0)),
      y0: Math.min(...words.map(w => w.bbox.y0)),
      x1: Math.max(...words.map(w => w.bbox.x1)),
      y1: Math.max(...words.map(w => w.bbox.y1)),
    } });
  }
  return lines;
}
