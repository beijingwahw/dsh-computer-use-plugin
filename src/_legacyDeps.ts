// Kept at the existing import path for released clients and offline replay tools.
// Both packages are runtime dependencies. Cache the pending import itself so
// concurrent callers share one validated module or the same diagnostic error.
function lazyModule<T>(pkg: string, load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => pending ??= load().catch((cause: unknown) => {
    throw new Error(`[image-runtime] Failed to load ${pkg}. Check the plugin installation and Node runtime.`, { cause });
  });
}

export type SharpLike = (
  // 对象输入形式对齐 sharp 官方 SharpInput（{ create } 造图 / { raw } 裸像素 / { text } 文本图）
  input?: Buffer | string | Uint8Array | { create?: { width: number; height: number; channels: number; background?: string }; text?: unknown; raw?: unknown; [k: string]: any },
  options?: { raw?: { width: number; height: number; channels: number }; density?: number; [k: string]: any },
) => SharpChainLike;

export interface SharpChainLike {
  // 允许对象式 resize({ width }) 以及位置式 resize(w, h, opts)
  resize(width: number | { width?: number; height?: number; fit?: string; [k: string]: any }, height?: number, opts?: any): SharpChainLike;
  crop(opts: any): SharpChainLike;
  extract(opts: any): SharpChainLike;
  rotate(angle?: number): SharpChainLike;
  composite(arr: any[]): SharpChainLike;
  toFormat(fmt: string, opts?: any): SharpChainLike;
  png(opts?: any): SharpChainLike;
  jpeg(opts?: any): SharpChainLike;
  grayscale(): SharpChainLike;
  negate(options?: { alpha?: boolean }): SharpChainLike;
  blur(sigma?: number): SharpChainLike;
  removeAlpha(): SharpChainLike;
  ensureAlpha(): SharpChainLike;
  raw(): SharpChainLike;
  toBuffer(opts?: any): Promise<Buffer>;
  toBuffer<T>(opts: { resolveWithObject: true } & T): Promise<{ data: Uint8Array | Buffer; info: any }>;
  toFile(p: string): Promise<any>;
  metadata(): Promise<{ width: number; height: number; format?: string; channels?: number; size?: number }>;
  stats(): Promise<any>;
  clone(): SharpChainLike;
}

export const getSharp = lazyModule<SharpLike>('sharp', async () => {
  const mod: any = await import('sharp');
  const fn = mod?.default?.default ?? mod?.default ?? mod;
  if (typeof fn !== 'function') throw new TypeError('sharp export is not callable');
  return fn;
});

export interface TesseractWordLike {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface TesseractWorkerLike {
  recognize(image: Buffer | Uint8Array | string, options?: Record<string, any>, output?: { blocks?: boolean }): Promise<{
    data: {
      text: string;
      confidence: number;
      words?: TesseractWordLike[];
      lines?: any[];
      paragraphs?: any[];
      blocks?: any[];
    };
  }>;
  terminate(): Promise<void>;
  setParameters?(params: Record<string, any>): Promise<void>;
  loadLanguage?(langs?: string): Promise<void>;
  initialize?(langs?: string, oem?: any): Promise<void>;
}

export interface TesseractLike {
  createWorker(langs?: string, oem?: any, opts?: any): Promise<TesseractWorkerLike>;
}

export const getTesseract = lazyModule<TesseractLike>('tesseract.js', async () => {
  const mod: any = await import('tesseract.js');
  const api = mod?.default?.default ?? mod?.default ?? mod;
  if (typeof api?.createWorker !== 'function') throw new TypeError('tesseract.js missing createWorker');
  return api;
});
