// test/r26.zoomFidelity.test.ts
// R26（真机校准立法，2026-11-20 run smoke-glm-r25 step40-42 实录）：zoom_inspect
// 裁剪帧的编码保真度下限。真机证据：保存对话框文件名框中的路径
// `C:\dsh-bench\...` 在 JPEG q75（compressWidth 1440）的 zoom 裁剪里，细斜杠
// 字形（\）被压缩涂抹到模型无法判读 —— agent 连续两轮 zoom 复核仍不能确认
// 反斜杠在不在，把任务时钟烧尽在「验证输入」上（30min 超时败因）。zoom 的
// 全部价值就是细读 —— 裁剪帧体积远小于全屏，编码质量理应有下限兜底：
// quality = max(config.jpegQuality, 92)。基线截图（take_screenshot 全屏帧）
// 的质量语义逐字节不变（体积约束仍在，零回归）。
//
// 铁律：零网络 / 零真实 GUI —— system 单例 save/restore 打桩（r29 census 同律），
// auto_descend:false 走直捕获路径（金字塔探测是 backend 命名空间直import，
// 不可打桩；保真度断言与金字塔无关）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import { contextManager } from '../src/contextManager.ts';
import { createZoomInspectTool } from '../src/tools/zoomInspect.ts';

const cfg = (over: Partial<Config> = {}): Config => ({
  jpegQuality: 75,
  compressWidth: 1440,
  gridDivisions: 10,
  ...over,
} as unknown as Config);

interface SeenOpts { format?: string; quality?: number; upscale?: number; gridDivisions?: number }

async function withStubbedCapture<T>(fn: (seen: SeenOpts[]) => Promise<T>): Promise<T> {
  const seen: SeenOpts[] = [];
  const origCap = system.captureScreenWithOverlay;
  const origSize = system.getScreenSize;
  const origAdd = (contextManager as any).addScreenshot;
  (system as any).captureScreenWithOverlay = async (opts: SeenOpts) => {
    seen.push({ ...opts });
    return {
      buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), // JPEG magic（最小桩体）
      width: 100, height: 100,
      dhash: '00', phash: null, regionDhash: null,
      unchanged: false, frameId: 1, transport: 'stub',
    };
  };
  (system as any).getScreenSize = async () => ({ width: 2560, height: 1600 });
  (contextManager as any).addScreenshot = async () => ({ currentId: 'stub-1' });
  try {
    return await fn(seen);
  } finally {
    (system as any).captureScreenWithOverlay = origCap;
    (system as any).getScreenSize = origSize;
    (contextManager as any).addScreenshot = origAdd;
  }
}

test('R26 a: 缺省 q75 配置 ⇒ zoom 裁剪编码质量 ≥ 92（细字形保真度下限）', async () => {
  await withStubbedCapture(async (seen) => {
    const tool = createZoomInspectTool(cfg());
    await tool.execute({ x: 0.5, y: 0.5, half_size: 0.15, auto_descend: false }, undefined);
    assert.equal(seen.length, 1, '恰一次捕获调用');
    const q = seen[0].quality as number;
    assert.ok(q >= 92, `zoom 裁剪质量 ${q} 应 ≥ 92（r25 真机：q75 下 \\ 字形不可判读）`);
  });
});

test('R26 b: 高于下限的配置（q95）不被降级 —— max() 单调，用户显式配置优先', async () => {
  await withStubbedCapture(async (seen) => {
    const tool = createZoomInspectTool(cfg({ jpegQuality: 95 }));
    await tool.execute({ x: 0.5, y: 0.5, auto_descend: false }, undefined);
    assert.equal(seen[0].quality, 95, 'q95 配置保持 95，绝不因下限法而降级');
  });
});

test('R26 c: 保真度下限不漂移其它捕获参数（format/upscale/细网格倍率原样）', async () => {
  await withStubbedCapture(async (seen) => {
    const tool = createZoomInspectTool(cfg());
    await tool.execute({ x: 0.5, y: 0.5, half_size: 0.1, auto_descend: false }, undefined);
    const o = seen[0];
    assert.equal(o.format, 'jpeg', '格式不变（仍 JPEG，只是质量下限）');
    assert.equal(o.gridDivisions, 20, '细网格 = gridDivisions×2 保持');
    // cropExtent = max(2560*0.2, 1600*0.2) = 512；upscale = min(8, max(1, 1440/512)) ≈ 2.8125
    assert.ok(Math.abs((o.upscale as number) - 2.8125) < 1e-9, `放大倍率公式不变（实际 ${o.upscale}）`);
  });
});
