import type { TestContext } from 'node:test';
import { getSharp, type SharpLike } from '../../src/_legacyDeps.ts';

/** 只捕获按需加载失败，夹具构造和断言异常交给测试运行器。 */
export async function withSharp<T>(t: Pick<TestContext, 'skip'>, fn: (s: SharpLike) => Promise<T>): Promise<T | undefined> {
  let s: SharpLike;
  try {
    s = await getSharp();
  } catch (e) {
    t.skip(`sharp not installed — ${e instanceof Error ? e.message.slice(0, 240) : ''}`);
    return undefined;
  }
  return fn(s);
}

/** 生成水平方向或垂直方向灰度渐变的 RGB 图，依赖不可用时直接报错。 */
export async function gradientPng(width: number, height: number, vertical: boolean): Promise<Buffer> {
  const sharp = await getSharp();
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = vertical ? Math.round((y * 255) / (height - 1)) : Math.round((x * 255) / (width - 1));
      const i = (y * width + x) * 3;
      data[i] = v; data[i + 1] = v; data[i + 2] = v;
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } }).png().toBuffer();
}
