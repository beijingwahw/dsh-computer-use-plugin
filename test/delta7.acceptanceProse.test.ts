// test/delta7.acceptanceProse.test.ts
// Δ-7 消费方义务兑现执法册（「计算了却丢弃」缺陷族第十六例 · #38）。
// click 族三工具（click_mouse / click_element / drag_mouse）的 acceptance
// retry-allowed prose 于 !effect.detected 分支断言 definitive 假因「the click/
// drag did NOT take effect (missed target / wrong window / grabbed nothing)」。
// 惟指纹退化时 detected 是保守 false（effect.unverifiable 在场，#34/#35 已
// surface 机读面）—— prose 把「未验证」伪报成「世界没响应（定罪盲点）」并诱导
// 盲重打，正是 Δ-7 doc（actionVerifier.stable.ts:34-39）「提示模型截图细看，
// 而非定罪盲点」立法禁止的缺陷。机读面（#34/#35）已诚实，prose 面独丢。
// 修复：detail 首句按 effect.unverifiable 条件分支 —— 退化 ⇒ 诚实「World change
// could NOT be verified (fingerprint degraded) — NOT a confirmed miss;
// take_screenshot 确认」；非退化（判定无变化）⇒ 原句逐字节不动。verdict/reason/
// remaining_attempts/attemptFailed 令牌经济（安全行为）逐字不动。
// 全离线确定性：clickElement/clickMouse 走 elementVerify/mouseVerify 注入缝
// （#35/P2b-3 同律，faithful degraded fixture）；dragMouse 无注入缝 ⇒ 走假
// adapter 真退化路径（#34 同律，real settleAndVerify→renderVerdict）—— 零网络/
// 零真截屏/零服务孵化。
import { patchSystem as installPatch } from './lib/systemPatch.ts';
import { frameSequence } from './lib/frameSequence.ts';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Config } from '../src/config.ts';
import { approval, resetApproval, setConfirmCodeChannel, type ConfirmCodeDelivery } from '../src/approval.ts';
import { system } from '../src/system.ts';
import * as backend from '../src/physicalBackend.ts';
import { setAccessibilityProvider, extractInteractiveElements } from '../src/uiExtractor.ts';
import { createClickElementTool, elementVerify } from '../src/tools/clickElement.ts';
import { createClickMouseTool, mouseVerify } from '../src/tools/clickMouse.ts';
import { createDragMouseTool } from '../src/tools/dragMouse.ts';
import type { BeforeState, CombinedEffect } from '../src/actionVerifier.ts';
import { setFreshnessPort, resetFreshnessProbe } from '../src/popupDetector.ts';

type Exec = (a: unknown) => Promise<string>;
const exec = (t: unknown): Exec => (t as unknown as { execute: Exec }).execute;
async function runJson(t: unknown, args: unknown): Promise<any> {
  return JSON.parse(await exec(t)(args));
}

// ─── 假件工坊（#35 / r43 同款）───
const originalSystem = {
  clickMouse: system.clickMouse.bind(system),
  dragMouse: system.dragMouse.bind(system),
  getScreenSize: system.getScreenSize.bind(system),
  getMousePosition: system.getMousePosition.bind(system),
};
const originalElementVerify = { captureBefore: elementVerify.captureBefore, settleAndVerify: elementVerify.settleAndVerify };
const originalMouseVerify = { captureBefore: mouseVerify.captureBefore, settleAndVerify: mouseVerify.settleAndVerify };

const patchSystem = installPatch<Record<string, unknown>>;

afterEach(() => {
  backend._setAdapterForTests(null);
  const host = system as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(originalSystem)) host[k] = v;
  elementVerify.captureBefore = originalElementVerify.captureBefore;
  elementVerify.settleAndVerify = originalElementVerify.settleAndVerify;
  mouseVerify.captureBefore = originalMouseVerify.captureBefore;
  mouseVerify.settleAndVerify = originalMouseVerify.settleAndVerify;
  setAccessibilityProvider(null as any);
  resetFreshnessProbe();
  resetApproval();
});

// 退化 CombinedEffect：detected 保守 false + unverifiable='screen:absent'
// （screen.effect_detected=null + unverifiable='absent' —— Δ-7 三态诚实降级，
//  #35 degradedEffect 逐字同款 faithful fixture）。
function degradedEffect(): CombinedEffect {
  return {
    detected: false,
    screen: { effect_detected: null, similarity_pct: 0, distance: 64, unverifiable: 'absent' },
    region: null,
    scale: 'none',
    afterBuffer: Buffer.alloc(0),
    afterHash: '',
    oscillation: null,
    unverifiable: 'screen:absent',
  };
}

// 判定无变化（非退化）：detected false + screen.effect_detected=false（明示判决，
// 无 unverifiable）—— 原 prose「did NOT take effect」必须逐字节保留（零回归）。
function judgedNoEffect(): CombinedEffect {
  return {
    detected: false,
    screen: { effect_detected: false, similarity_pct: 100, distance: 0 },
    region: null,
    scale: 'none',
    afterBuffer: Buffer.alloc(0),
    afterHash: '',
    oscillation: null,
  };
}

// 审批闸门开、公证/风险/逆转道关、验证开 —— #35 CFG 同律（最小过闸面）。
const CFG = {
  enableApprovalGate: true,
  dangerPatterns: 'send,发送,delete,删除',
  enableRiskGate: false, riskPatterns: '',
  maxTextLength: 1000, focusMaxAgeMs: 60_000,
  enableNotarizationLock: false, enableRefuteCourt: false,
  verifyActions: true, dryRun: false,
  adaptiveSettle: false, actionSettleMs: 1, noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0.15, physicsRules: '', intentVerify: false,
  enableOcr: false, ocrLang: 'eng', autoRemember: false, enableInteractivityProbe: false,
  enableJournal: false,
} as unknown as Config;

/** 恒 fresh 假探针 —— 过 W6R fail-closed 时效闸（#35 同法）。 */
function armFresh(): void {
  setFreshnessPort({ groundingHash: () => 'a'.repeat(64), captureCurrentHash: async () => 'a'.repeat(64) });
}

/** 铸一枚已授予的令牌（W6R fail-closed：授予须带外码 —— #35/P2b-3 同律）。 */
function grantedToken(desc: string): string {
  const sink: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(d => { sink.push({ ...d }); });
  const pa = approval.request(desc);
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: sink[0]?.confirmCode }).ok, true, '令牌授予');
  return pa.token;
}

async function elId(name: string): Promise<number> {
  const els = await extractInteractiveElements(true);
  const hit = els.find(e => e.name === name);
  assert.ok(hit, `元素树含「${name}」`);
  return hit.id;
}

// 可编程指纹适配器（#34/r43 同款）：takeScreenshot 按调用序出队 dhash/region_dhash。
let TINY_JPEG = '';
async function castTinyJpeg(): Promise<void> {
  if (TINY_JPEG) return;
  const { default: sharp } = await import('sharp');
  TINY_JPEG = (await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 90, g: 90, b: 90 } },
  }).jpeg().toBuffer()).toString('base64');
}
const fingerprintAdapter = frameSequence(() => TINY_JPEG);
const SCREEN_A = '7777777777777777';
const REGION_R = 'aaaaaaaaaaaaaaaa';
// after 屏幕指纹=''（空串）⇒ reportEffect 'absent' 退化 ⇒ detected 保守 false +
// unverifiable='screen:absent'（#34 实锤）。
const DEGRADED_SCREEN = [SCREEN_A, ''];
const STEADY_REGION = [REGION_R, REGION_R];

/** 退化路径公共断言：prose 不再定罪盲点，改为诚实「未验证 + 截图细看」。
 *  verdict/reason/remaining_attempts/令牌经济逐字不动（安全行为零回归）。 */
function assertHonestDegradedProse(out: any, tool: string): void {
  assert.equal(out.status, 'SUCCESS', `${tool}: 派发成功返回（验收裁决在锚点）`);
  const acc = out.state_anchor.acceptance;
  assert.equal(acc.verdict, 'retry-allowed', `${tool}: 裁决方言不动`);
  assert.equal(acc.reason, 'no-effect', `${tool}: reason 不动`);
  assert.equal(acc.remaining_attempts, 4, `${tool}: 默认预算 5 已用 1（令牌经济不动）`);
  const detail: string = acc.detail;
  // 定罪盲点已除：不再断言 definitive 假因。
  assert.doesNotMatch(detail, /did NOT take effect/, `${tool}: 不再伪报「世界没响应」`);
  assert.doesNotMatch(detail, /missed target|wrong window|grabbed nothing/, `${tool}: 不再断言假因`);
  // Δ-7 诚实降级：未验证 ≠ 判定无变化，提示截图细看而非盲重打。
  assert.match(detail, /could NOT be verified/, `${tool}: 诚实「未验证」`);
  assert.match(detail, /fingerprint degraded: screen:absent/, `${tool}: 携退化注记（机读面同源）`);
  assert.match(detail, /NOT a confirmed miss/, `${tool}: 显式排除定罪盲点`);
  assert.match(detail, /take_screenshot/, `${tool}: 指引截图细看（Δ-7 doc 兑现）`);
  // 重试指引前置保留（p2b-fixes:292 同律 —— 免二次打扰）。
  assert.match(detail, /RETRY within the SAME approval/, `${tool}: 同一授权内重试指引保留`);
  // clickElement/clickMouse 把 acceptance.detail 前置入 next_step；dragMouse 的
  // next_step 走独立输运判词阶梯（dragMouse.ts:582-590，不前置 acceptance.detail）
  // —— 既有设计差异，非 #38 prose 缺陷面，故只对前两者验 next_step 重试指引。
  if (tool !== 'drag_mouse') {
    assert.match(out.next_step, /RETRY within the SAME approval/, `${tool}: next_step 重试指引保留`);
  }
  // 机读面 unverifiable 仍在场（#34/#35 不回归）。
  assert.equal(out.state_anchor.effect.unverifiable, 'screen:absent', `${tool}: 机读面退化注记在场`);
}

test('Δ-7 #38 click_element: 退化指纹 ⇒ acceptance prose 诚实「未验证」（不再定罪 missed target）', async () => {
  armFresh();
  patchSystem({ clickMouse: async () => { /* noop */ }, getScreenSize: async () => ({ width: 1920, height: 1080 }) });
  setAccessibilityProvider(async () => ({
    children: [{ role: 'button', name: '删除全部', rect: { x: 400, y: 500, width: 100, height: 40 } }],
  }));
  elementVerify.captureBefore = async (): Promise<BeforeState> => ({ screen: 'ab', region: null, focus: null });
  elementVerify.settleAndVerify = async (): Promise<CombinedEffect> => degradedEffect();
  const tool = createClickElementTool(CFG);
  const token = grantedToken('点击「删除全部」清空列表');
  const out = await runJson(tool, { id: await elId('删除全部'), approval_token: token });
  assertHonestDegradedProse(out, 'click_element');
});

test('Δ-7 #38 click_mouse: 退化指纹 ⇒ acceptance prose 诚实「未验证」（不再定罪 missed target）', async () => {
  armFresh();
  patchSystem({
    clickMouse: async () => { /* noop */ },
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
  });
  mouseVerify.captureBefore = async (): Promise<BeforeState> => ({ screen: 'ab', region: null, focus: null });
  mouseVerify.settleAndVerify = async (): Promise<CombinedEffect> => degradedEffect();
  const tool = createClickMouseTool(CFG);
  const token = grantedToken('click 删除 to remove temp.docx');
  const out = await runJson(tool, { x: 0.5, y: 0.5, target_description: '删除 temp.docx', approval_token: token });
  assertHonestDegradedProse(out, 'click_mouse');
});

test('Δ-7 #38 drag_mouse: 退化指纹（真 adapter 路径）⇒ acceptance prose 诚实「未验证」（不再定罪 grabbed nothing）', async () => {
  await castTinyJpeg();
  armFresh();
  patchSystem({
    dragMouse: async () => { /* noop */ },
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
  });
  backend._setAdapterForTests(fingerprintAdapter(DEGRADED_SCREEN, STEADY_REGION) as never);
  const tool = createDragMouseTool(CFG);
  const token = grantedToken('drag 删除文件 to trash');
  const out = await runJson(tool, { startX: 0.1, startY: 0.1, endX: 0.5, endY: 0.5, target_description: '删除文件', approval_token: token });
  assertHonestDegradedProse(out, 'drag_mouse');
});

// 零回归：判定无变化（非退化，无 unverifiable）⇒ 原 prose 逐字节保留。
test('Δ-7 #38 click_element 零回归: 判定无变化（非退化）⇒ 原「did NOT take effect」prose 逐字节不动', async () => {
  armFresh();
  patchSystem({ clickMouse: async () => { /* noop */ }, getScreenSize: async () => ({ width: 1920, height: 1080 }) });
  setAccessibilityProvider(async () => ({
    children: [{ role: 'button', name: '删除全部', rect: { x: 400, y: 500, width: 100, height: 40 } }],
  }));
  elementVerify.captureBefore = async (): Promise<BeforeState> => ({ screen: 'ab', region: null, focus: null });
  elementVerify.settleAndVerify = async (): Promise<CombinedEffect> => judgedNoEffect();
  const tool = createClickElementTool(CFG);
  const token = grantedToken('点击「删除全部」清空列表');
  const out = await runJson(tool, { id: await elId('删除全部'), approval_token: token });
  const acc = out.state_anchor.acceptance;
  assert.equal(acc.verdict, 'retry-allowed');
  assert.equal(acc.detail,
    'No verified world change — the click did NOT take effect (missed target / wrong window). ' +
    'Token STILL VALID (4 attempts left): re-locate the element (take_screenshot) ' +
    'and RETRY within the SAME approval. Do NOT ask the user again.',
    '非退化判定无变化 ⇒ 原 prose 逐字节保留（条件分支只动退化路径）');
  assert.equal(out.state_anchor.effect.unverifiable, undefined, '非退化 ⇒ 机读面无 unverifiable');
});

// 源级金丝雀：三工具 detail 首句同律按 effect.unverifiable 条件分支（防回归 ——
// 任一工具静默退回无条件定罪句即红）。'NOT a confirmed miss' 是 prose 退化分支
// 独有短语（机读面 #34/#35 无此串），'did NOT take effect' 守卫非退化原句仍在。
test('Δ-7 #38 源级: click 族三工具 acceptance detail 首句按 unverifiable 条件分支', () => {
  const faces = ['clickMouse', 'clickElement', 'dragMouse'];
  for (const f of faces) {
    const src = readFileSync(new URL(`../src/tools/${f}.ts`, import.meta.url), 'utf8');
    assert.ok(src.includes('NOT a confirmed miss'),
      `${f}: 退化分支诚实排除定罪盲点（Δ-7 doc 兑现，prose 独有短语）`);
    assert.ok(src.includes('did NOT take effect'),
      `${f}: 非退化分支保留原判定无变化 prose（条件分支只动退化路径）`);
  }
});