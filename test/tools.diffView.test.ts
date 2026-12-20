// test/tools.diffView.test.ts
// W6R-B7 补强：src/tools/diffView.ts 工具层直测（此前零直接覆盖）。
// 全离线确定性：
//   · 服务端帧路径：backend.noteFrameForDiff 摆帧 + _setAdapterForTests 假
//     frameDiff 回放 changed_regions / region_count / annotated_image_base64；
//   · 客户端 legacy 路径：contextManager 入窗两张 sharp 铸的微小 PNG（真实依赖，
//     离线确定性），computeDiffRegions/renderDiffOverlay 走真像素；
//   · 焦点位移：focusTracker.set 注入动作点（W₁ 空间位移的输入）。
// 覆盖面：素材不足拒绝、identical 分支、区域换算/排序/面积、差分图入窗
// （diff_screenshot 锚点）、持续性标注（G-1 三观测后 persistent）、空间位移
// 话术（H-1）、frameDiff 失败的诚实错误。
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import * as backend from '../src/physicalBackend.ts';
import { resetDiffFrameRing } from '../src/physicalBackend.surface.ts';
import { contextManager } from '../src/contextManager.ts';
import { focusTracker } from '../src/focusTracker.ts';
import { resetDiffPersistence } from '../src/visualDiff.ts';
import { createDiffViewTool } from '../src/tools/diffView.ts';
import { getSharp } from '../src/_legacyDeps.ts';

type Exec = (a: unknown) => Promise<string>;
const exec = (t: unknown): Exec => (t as unknown as { execute: Exec }).execute;
const tool = createDiffViewTool();

/** sharp 铸图（真实依赖 —— 离线确定性）：纯色小图 */
async function pngDataUrl(color: string, w = 16, h = 16): Promise<string> {
  const sharp = await getSharp();
  const buf = await sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
  return `data:image/png;base64,${buf.toString('base64')}`;
}
async function jpegBase64(color: string): Promise<string> {
  const sharp = await getSharp();
  const buf = await sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).jpeg().toBuffer();
  return buf.toString('base64');
}

/** 散点块 PNG data URL（动画/散点刷新形态：多中块分散、无单块 ≥25% 画幅 —— 镜像 pan121 scatteredPng） */
async function scatteredDataUrl(
  base: number, blocks: Array<{ x: number; y: number; w: number; h: number; v: number }>, w = 800, h = 800,
): Promise<string> {
  const sharp = await getSharp();
  const raw = Buffer.alloc(w * h * 3);
  raw.fill(base, 0, w * h * 3);
  for (const b of blocks) {
    for (let y = b.y; y < Math.min(h, b.y + b.h); y++) {
      for (let x = b.x; x < Math.min(w, b.x + b.w); x++) {
        const i = (y * w + x) * 3;
        raw[i] = b.v; raw[i + 1] = b.v; raw[i + 2] = b.v;
      }
    }
  }
  const buf = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  return `data:image/png;base64,${buf.toString('base64')}`;
}

/** 行纹理 PNG data URL（水平均匀 —— 纵向滚动配准的理想输入，镜像 pan121 rowTexturePng） */
async function rowTextureDataUrl(vAtY: (y: number) => number, w = 800, h = 600): Promise<string> {
  const sharp = await getSharp();
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    const v = vAtY(y);
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      raw[i] = v; raw[i + 1] = v; raw[i + 2] = v;
    }
  }
  const buf = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  return `data:image/png;base64,${buf.toString('base64')}`;
}

/** 摆帧 + 装 frameDiff 假面 */
function serverFrames(
  changed_regions: Array<{ x: number; y: number; width: number; height: number }>,
  opts: { annotated?: string } = {},
): void {
  backend._setAdapterForTests({
    frameDiff: async () => ({
      ok: true as const,
      value: {
        changed_regions,
        region_count: changed_regions.length,
        ...(opts.annotated ? { annotated_image_base64: opts.annotated } : {}),
      },
    }),
  } as never);
  backend.noteFrameForDiff(7);
  backend.noteFrameForDiff(8);
}

beforeEach(() => {
  resetDiffFrameRing();
  resetDiffPersistence();
  contextManager.reset();
  focusTracker.clear();
});

after(async () => {
  resetDiffFrameRing();
  resetDiffPersistence();
  contextManager.reset();
  focusTracker.clear();
  backend._setAdapterForTests(null);
});

test('diff_view: 素材不足 —— 上下文无图且无服务端帧 ⇒ [System] 指引', async () => {
  const out = await exec(tool)({});
  assert.match(out, /^\[System\]: Need at least 2 screenshots/);
  assert.match(out, /Take a screenshot, perform an action, then take another/);
});

test('diff_view: 服务端 identical（region_count=0）—— 像素级相同的诚实结论', async () => {
  serverFrames([]);
  const out = JSON.parse(await exec(tool)({}));
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.compared, 'server frames #7 -> #8');
  assert.equal(out.state_anchor.changed_fraction_pct, 0);
  assert.equal(out.state_anchor.regions, 0);
  assert.match(out.next_step, /pixel-identical/);
  assert.match(out.next_step, /NO visual effect/);
});

test('diff_view: 服务端单区域 —— 面积百分比 / tiles / bbox / center 换算', async () => {
  serverFrames([{ x: 0.1, y: 0.2, width: 0.2, height: 0.1 }]); // 面积 0.02
  const out = JSON.parse(await exec(tool)({}));
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.regions, 1);
  assert.equal(out.state_anchor.changed_fraction_pct, 2, 'round(0.02*10000)/100 = 2%');
  assert.equal(out.state_anchor.persistent_regions, 0, '首观测不自证持续');
  const line = out.state_anchor.region_list[0] as string;
  assert.match(line, /- Δ1: bbox=\(0\.10,0\.20\)-\(0\.30,0\.30\) center=\(0\.200, 0\.250\) size=5$/,
    'tiles = max(1, round(0.02*256)) = 5');
  assert.match(out.next_step, /Δ centers are click-ready coordinates/);
  assert.equal('diff_screenshot' in out.state_anchor, false, '无标注图 ⇒ 不入窗');
});

test('diff_view: 服务端多区域 —— 面积降序重编号（Δ1 = 大区域）', async () => {
  serverFrames([
    { x: 0.0, y: 0.0, width: 0.1, height: 0.1 },  // tiles round(2.56)=3
    { x: 0.5, y: 0.5, width: 0.4, height: 0.2 },  // tiles round(20.48)=20
  ]);
  const out = JSON.parse(await exec(tool)({}));
  assert.equal(out.state_anchor.regions, 2);
  const lines = out.state_anchor.region_list as string[];
  assert.match(lines[0], /- Δ1: bbox=\(0\.50,0\.50\)-\(0\.90,0\.70\)/, '大区域排前且重编号');
  assert.match(lines[1], /- Δ2: bbox=\(0\.00,0\.00\)-\(0\.10,0\.10\)/);
  assert.equal(out.state_anchor.changed_fraction_pct, 9, 'round((0.01+0.08)*10000)/100');
});

test('diff_view: 标注图在场 —— 差分图入窗成新观察基准（diff_screenshot 锚点）', async () => {
  const annotated = await jpegBase64('#7f7f7f');
  serverFrames([{ x: 0.2, y: 0.2, width: 0.1, height: 0.1 }], { annotated });
  const out = JSON.parse(await exec(tool)({}));
  assert.equal(out.status, 'SUCCESS');
  assert.ok(Number.isInteger(out.state_anchor.diff_screenshot), '差分图入窗（currentId 锚点）');
  assert.ok(contextManager.imageCount() >= 1, 'contextManager 确实持有差分图');
  assert.match(out.next_step, /Red dashed boxes/);
});

test('diff_view: H-1 空间位移 —— 动作点远处的变化给 FAR 话术 + w1 数值', async () => {
  serverFrames([{ x: 0.1, y: 0.1, width: 0.2, height: 0.2 }]); // 中心 (0.2, 0.2)
  focusTracker.set(0.9, 0.9); // 动作点远离变化区
  const out = JSON.parse(await exec(tool)({}));
  const sd = out.state_anchor.spatial_displacement;
  assert.ok(sd, '有焦点 ⇒ spatial_displacement 在场');
  assert.deepEqual(sd.focus, { x: 0.9, y: 0.9 });
  assert.equal(sd.w1, 0.99, '单区域质量全押：hypot(0.9-0.2, 0.9-0.2)=0.98995 → round 千分位');
  assert.equal(sd.nearest_region, 1);
  // #30 信息视图三键同源透传（单区域熵退化：ln n=0 ⇒ w1Info===w1、infoRatio===1、nearestDistance===w1）
  assert.equal(sd.w1_info, 0.99, 'w1Info 单区域熵退化 === w1（同源透传，非占位/重算）');
  assert.equal(sd.info_ratio, 1, '单区域两视图无分歧 ⇒ infoRatio===1');
  assert.equal(sd.nearest_distance, 0.99, '单区域质量加权最近距离 === w1');
  assert.equal(sd.reading, 'change happened FAR from your action — side-effect or your causal model is wrong');
  assert.match(out.next_step, /Spatial displacement is LARGE/);
});

test('diff_view: H-1 信息视图分歧 —— 远处小 minority 被近处大面积掩蔽 ⇒ info_ratio>1 显形（#30）', async () => {
  // 区域1：大面积中心就在动作点（质量视图称王，d=0）；区域2：小面积远处独特变化（自信息高）
  serverFrames([
    { x: 0.3, y: 0.3, width: 0.4, height: 0.4 },   // center(0.5,0.5) tiles=round(0.16*256)=41
    { x: 0.9, y: 0.9, width: 0.05, height: 0.05 }, // center(0.925,0.925) tiles=max(1,round(0.64))=1
  ]);
  focusTracker.set(0.5, 0.5); // 动作点 = 大区域中心
  const out = JSON.parse(await exec(tool)({}));
  const sd = out.state_anchor.spatial_displacement;
  assert.ok(sd, '有焦点 ⇒ spatial_displacement 在场');
  // 消费方义务（visualDiff.ts:626-629）：按分歧提示模型细看 minority —— 分歧度必须机读显形
  assert.ok(sd.w1_info > sd.w1, `信息视图揭穿远 minority（w1_info=${sd.w1_info} > w1=${sd.w1}）`);
  assert.ok(sd.info_ratio > 1.2, `两视图分歧显形（info_ratio=${sd.info_ratio}）—— 非占位常量 1`);
  assert.equal(sd.nearest_region, 1, '最近区域 = 动作点处的大区域（质量加权最近）');
  assert.equal(sd.nearest_distance, 0, '大区域中心就在动作点 ⇒ 最近距离 0（同源透传）');
});

test('diff_view: G-1 持续性 —— 同区域三次观测后标 persistent + STRUCTURAL 话术', async () => {
  serverFrames([{ x: 0.3, y: 0.3, width: 0.1, height: 0.1 }]);
  const first = JSON.parse(await exec(tool)({}));
  assert.equal(first.state_anchor.persistent_regions, 0, '首观测：先判后记（不自证持续）');
  const second = JSON.parse(await exec(tool)({}));
  assert.equal(second.state_anchor.persistent_regions, 0, '第二次：窗口内仅 1 次历史观测（门槛 ≥2）');
  assert.doesNotMatch(second.state_anchor.region_list[0], /\[persistent\]/);
  const third = JSON.parse(await exec(tool)({}));
  assert.equal(third.state_anchor.persistent_regions, 1, '第三次：2 次历史观测 ⇒ persistent');
  assert.match(third.state_anchor.region_list[0], /\[persistent\]/);
  assert.match(third.next_step, /STRUCTURAL changes/);
});

test('diff_view: 客户端 legacy 路径 —— 上下文两同图 ⇒ pixel-identical', async () => {
  const png = await pngDataUrl('#404040');
  await contextManager.addScreenshot(png);
  await contextManager.addScreenshot(png);
  const out = JSON.parse(await exec(tool)({}));
  assert.equal(out.status, 'SUCCESS');
  assert.match(out.state_anchor.compared, /^#\d+ -> #\d+$/);
  assert.equal(out.state_anchor.regions, 0);
  assert.match(out.next_step, /pixel-identical/);
});

test('diff_view: 客户端 legacy 路径 —— 黑白两图 ⇒ 检出区域 + 差分图入窗', async () => {
  const black = await pngDataUrl('#000000', 64, 64);
  const white = await pngDataUrl('#ffffff', 64, 64);
  const r1 = await contextManager.addScreenshot(black);
  const r2 = await contextManager.addScreenshot(white);
  const out = JSON.parse(await exec(tool)({}));
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.compared, `#${r1.currentId} -> #${r2.currentId}`);
  assert.ok(out.state_anchor.regions >= 1, '全屏变化至少一个区域');
  assert.ok(out.state_anchor.changed_fraction_pct > 50, '黑白全反：变化占比过半');
  assert.ok(Number.isInteger(out.state_anchor.diff_screenshot), '差分图入窗');
});

test('diff_view: frameDiff 失败 —— [Error] 诚实透传', async () => {
  backend._setAdapterForTests({
    frameDiff: async () => ({ ok: false as const, error: { kind: 'internal_error', detail: 'ring corrupt' } }),
  } as never);
  backend.noteFrameForDiff(7);
  backend.noteFrameForDiff(8);
  const out = await exec(tool)({});
  assert.match(out, /^\[Error\]: Diff failed: /);
});

test('diff_view: 本地路径动画/散点刷新 —— reliability=diff-unreliable 机读 surfaced + prose 诚实标注（#31 消费方义务）', async () => {
  // 镜像 pan121 动画 fixture：均匀底 + 6 分散中块（各 ~9.5% 画幅，无单块 ≥25%，无平移结构）
  const before = await scatteredDataUrl(100, []);
  const blocks = [0, 1, 2, 3, 4, 5].map(i => ({
    x: (i % 3) * 270 + 10, y: Math.floor(i / 3) * 430 + 10, w: 190, h: 320, v: 240,
  }));
  const after = await scatteredDataUrl(100, blocks);
  await contextManager.addScreenshot(before);
  await contextManager.addScreenshot(after);
  const out = JSON.parse(await exec(tool)({}));
  assert.equal(out.status, 'SUCCESS');
  assert.ok(out.state_anchor.regions >= 5, `碎片化多区域（实测 ${out.state_anchor.regions}）`);
  // 机读面：整体丢弃的 reliability/reliabilityNote 今同源透传 surfaced
  assert.equal(out.state_anchor.reliability, 'diff-unreliable', '动画形态 ⇒ 机读面诚实标注不可靠（非整体丢弃）');
  assert.match(out.state_anchor.reliability_note, /animation|video/, '归因注记同源透传（消费方可转述）');
  // prose 消费方义务（visualDiff.ts:34-36/285）：不得把「整屏都在变」当结构变化上报
  assert.match(out.next_step, /UNRELIABLE/, 'prose 诚实标注不可靠（兑现消费方义务）');
  assert.doesNotMatch(out.next_step, /STRUCTURAL/, '不可靠差分不得声称结构变化');
  assert.doesNotMatch(out.next_step, /click-ready coordinates/, '噪声区域中心不得冒充可点击目标');
});

test('diff_view: 本地路径滚动配准 —— registration 机读 surfaced（#31 整体丢弃修复）', async () => {
  // 镜像 pan121 滚动 fixture：行纹理纵向平移 40 源行 ⇒ 相干位移配准
  const vAt = (y: number): number => 30 + ((y * 7) % 200);
  const before = await rowTextureDataUrl(vAt);
  const after = await rowTextureDataUrl((y) => (y < 40 ? 250 : vAt(y - 40)));
  await contextManager.addScreenshot(before);
  await contextManager.addScreenshot(after);
  const out = JSON.parse(await exec(tool)({}));
  assert.equal(out.status, 'SUCCESS');
  assert.ok(out.state_anchor.registration, '相干平移 ⇒ registration 机读 surfaced（非整体丢弃）');
  assert.ok(out.state_anchor.registration.displacement, '配准位移报告同源透传');
  assert.notEqual(out.state_anchor.reliability, 'diff-unreliable', '配准解释 ⇒ 可靠（不误标）');
});
