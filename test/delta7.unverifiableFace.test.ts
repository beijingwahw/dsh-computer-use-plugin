// test/delta7.unverifiableFace.test.ts
// Δ-7 消费方义务兑现执法册（「计算了却丢弃」缺陷族第十二例 · #34）。
// 生产者契约（src/actionVerifier.stable.ts:36-39 + actionVerifier.ts:271-289）：
//   指纹退化 ⇒ EffectReport.effect_detected=null ⇒ CombinedEffect.detected 保守
//   false（绝不当变化采信），并携带 unverifiable 注记，让消费方把「未验证」与
//   「判定无变化」区分开（提示模型截图细看，而非定罪盲点）。
// 缺陷：click 族四工具（click_mouse / type_text / drag_mouse / press_hotkey）的
//   effect 机读锚点整体丢弃 unverifiable —— src/tools 零引用、未落盘。非工具
//   消费方 sandbox/apply.ts:306 却尊重它（退化 ⇒ 返回 null 缺席，不误杀成失败）。
//   模型只看到 detected:false，无法区分「世界没响应」与「证据不可用」。
// 修复：四锚点纯加法补 ...(effect.unverifiable ? { unverifiable } : {})。
// 全离线确定性：假 adapter（physicalBackend._setAdapterForTests）+ 假 system
//   monkey-patch + 可编程指纹（after 空串 ⇒ Δ-7 absent 退化）—— 零网络/零真截屏。
import { patchSystem as installPatch } from './lib/systemPatch.ts';
import { frameSequence } from './lib/frameSequence.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import type { Config } from '../src/config.ts';
import { createClickMouseTool } from '../src/tools/clickMouse.ts';
import { createTypeTextTool } from '../src/tools/typeText.ts';
import { createDragMouseTool } from '../src/tools/dragMouse.ts';
import { createPressHotkeyTool } from '../src/tools/pressHotkey.ts';
import { focusTracker } from '../src/focusTracker.ts';
import { recordTargetWindow, _resetWindowFocusGuardForTest } from '../src/windowFocusGuard.ts';

type Exec = (a: unknown) => Promise<string>;
const exec = (t: unknown): Exec => (t as unknown as { execute: Exec }).execute;
async function runJson(t: unknown, args: unknown): Promise<any> {
  return JSON.parse(await exec(t)(args));
}

// ─── 假件工坊（r43.dialectHardening 同款）───
const originalSystem = {
  clickMouse: system.clickMouse.bind(system),
  typeText: system.typeText.bind(system),
  dragMouse: system.dragMouse.bind(system),
  pressHotkey: system.pressHotkey.bind(system),
  getScreenSize: system.getScreenSize.bind(system),
  getMousePosition: system.getMousePosition.bind(system),
};
const patchSystem = installPatch<Record<string, unknown>>;
after(() => {
  backend._setAdapterForTests(null);
  const host = system as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(originalSystem)) host[k] = v;
  focusTracker.clear();
  _resetWindowFocusGuardForTest();
});

// 终帧取证非 metaOnly（读图路径）⇒ 携真 JPEG 字节（pan15-19 / r43 同款 tiny 帧）。
let TINY_JPEG = '';
async function castTinyJpeg(): Promise<void> {
  if (TINY_JPEG) return;
  const { default: sharp } = await import('sharp');
  TINY_JPEG = (await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 90, g: 90, b: 90 } },
  }).jpeg().toBuffer()).toString('base64');
}

/** 可编程指纹适配器：takeScreenshot 按调用序出队 dhash/region_dhash（耗尽重复末值）。 */
const fingerprintAdapter = frameSequence(() => TINY_JPEG);

// 64 位指纹样本（hex；避开 normalizeHash 位串误读陷阱 —— r43 同款）。
const SCREEN_A = '7777777777777777'; // 合法非零 before 指纹
const REGION_R = 'aaaaaaaaaaaaaaaa'; // 区域恒同 ⇒ effect_detected=false（不退化）
// after 屏幕指纹 = ''（空串）⇒ reportEffect 'absent' 退化（epochDelta:467-470 实锤）
// ⇒ screen.effect_detected=null ⇒ detected 保守 false + unverifiable='screen:absent'。
const DEGRADED_SCREEN = [SCREEN_A, ''];
const STEADY_REGION = [REGION_R, REGION_R];

// 四工具共用干净配置：全闸关 + 验证开 + 非自适应 settle（终帧取证读图路径）。
const CFG = {
  maxTextLength: 1000, focusMaxAgeMs: 60_000,
  enableRiskGate: false, riskPatterns: '', enableApprovalGate: false, dangerPatterns: '',
  enableNotarizationLock: false, enableRefuteCourt: false,
  enableOcr: false, ocrLang: 'eng', dryRun: false,
  verifyActions: true, intentVerify: false, autoRemember: false,
  adaptiveSettle: false, actionSettleMs: 1, noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0.15, physicsRules: '', enableInteractivityProbe: false,
  enableJournal: false,
} as unknown as Config;

/** 退化路径公共断言：detected 保守 false（绝不当变化采信）+ unverifiable 注记浮出机读面。 */
function assertDegradedFace(out: any, tool: string): void {
  assert.equal(out.status, 'SUCCESS', `${tool}: 状态语义不变（诚实分层）`);
  const effect = out.state_anchor.effect;
  assert.equal(typeof effect, 'object', `${tool}: 验证面在场（非 verification-off）`);
  assert.equal(effect.detected, false, `${tool}: 指纹退化 ⇒ 保守 false（绝不当变化采信）`);
  // Δ-7 消费方义务：降级注记必须浮出 —— 「未验证」≠「判定无变化」。
  assert.equal(effect.unverifiable, 'screen:absent',
    `${tool}: unverifiable 机读面在场（修复前整体丢弃 ⇒ undefined）`);
}

test('Δ-7 #34 click_mouse: 退化指纹（after 空）⇒ effect.unverifiable 浮出机读面', async () => {
  await castTinyJpeg();
  patchSystem({
    clickMouse: async () => { /* noop */ },
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
  });
  backend._setAdapterForTests(fingerprintAdapter(DEGRADED_SCREEN, STEADY_REGION) as never);
  const out = await runJson(createClickMouseTool(CFG), { x: 0.5, y: 0.5, target_description: 'File menu' });
  assertDegradedFace(out, 'click_mouse');
});

test('Δ-7 #34 type_text: 退化指纹（after 空）⇒ effect.unverifiable 浮出机读面', async () => {
  await castTinyJpeg();
  patchSystem({
    typeText: async () => { /* noop */ },
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    getMousePosition: async () => ({ x: 100, y: 100 }), // 焦点兜底 → 区域验证开启
  });
  backend._setAdapterForTests(fingerprintAdapter(DEGRADED_SCREEN, STEADY_REGION) as never);
  const out = await runJson(createTypeTextTool(CFG), { text: 'hello world' });
  assertDegradedFace(out, 'type_text');
});

test('Δ-7 #34 drag_mouse: 退化指纹（after 空）⇒ effect.unverifiable 浮出机读面', async () => {
  await castTinyJpeg();
  patchSystem({
    dragMouse: async () => { /* noop */ },
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
  });
  backend._setAdapterForTests(fingerprintAdapter(DEGRADED_SCREEN, STEADY_REGION) as never);
  const out = await runJson(createDragMouseTool(CFG), { startX: 0.1, startY: 0.1, endX: 0.5, endY: 0.5, target_description: '拖到文件夹' });
  assertDegradedFace(out, 'drag_mouse');
});

test('Δ-7 #34 press_hotkey: 退化指纹（after 空）⇒ effect.unverifiable 浮出机读面', async () => {
  await castTinyJpeg();
  // press_hotkey 主 effect 锚点仅在「选族和弦 + caret 锚在场」时入场（ΑΝΒ-2：
  // 非选族/无锚 ⇒ 零快照盲态，回执逐字节不变）。故用选族 shift+end + 目标窗记账。
  focusTracker.clear();
  _resetWindowFocusGuardForTest();
  recordTargetWindow({ keyword: '记事本' });
  patchSystem({
    pressHotkey: async () => { /* noop */ },
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
  });
  backend._setAdapterForTests(fingerprintAdapter(DEGRADED_SCREEN, STEADY_REGION) as never);
  const out = await runJson(createPressHotkeyTool(CFG), { keys: ['shift', 'end'] });
  assertDegradedFace(out, 'press_hotkey');
});

// ─── 源级金丝雀：四锚点同律补键（防回归 —— 任一锚点静默丢键即红）───
test('Δ-7 #34 源级: click 族四工具 effect 锚点同律携带 unverifiable 加法式键', async () => {
  const { readFileSync } = await import('node:fs');
  const faces = ['clickMouse', 'typeText', 'dragMouse', 'pressHotkey'];
  for (const f of faces) {
    const src = readFileSync(new URL(`../src/tools/${f}.ts`, import.meta.url), 'utf8');
    assert.ok(src.includes('...(effect.unverifiable ? { unverifiable: effect.unverifiable } : {})'),
      `${f}: effect 锚点纯加法补 unverifiable（消费方义务兑现）`);
  }
});