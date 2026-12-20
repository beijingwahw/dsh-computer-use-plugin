// test/dg37.notaryFreshness.test.ts
// D-G37（Τ1-6 留案 · notary 证据时效闸同族对齐）执法册：
//   ΤΕΛ-6/D-G32·M3 的 notaryEvidenceStale 10s 时效执法此前只纳入 clickMouse
//   （dangerous+token+非 dryRun 面）。click_element / drag_mouse 同样在放行路径
//   上取公证证据（落点 OCR 实读 + 白盒控件名）并派发不可逆动作，却不记录取证
//   时刻、不判证据过期 —— 取证到派发之间隔着 escrow 铸预案 / captureBefore /
//   接地探针 / 多次截屏（C1-5 M3 实测可隔 10s+），过期 OCR 证据仍能驱动派发。
//   本册把时效闸对齐到两同族管线（镜像 clickMouse freshnessStage）：
//     · 取证成功（任一通道读到非空）⇒ 记 notaryEvidenceAt；
//     · 派发前（beginAttempt 预留之前）证据龄 > 10s ⇒ fail-closed 拒绝
//       （reason='notary-evidence-stale'，令牌未烧）；
//     · 过期是「新鲜度阳性的失效发现」（同 drifted 律）⇒ 不受
//       allowUnverifiedDangerous 逃生门豁免；
//     · 新鲜证据（龄 ≤ 10s）⇒ 闸放行，旧派发/验收语义逐字节零回归。
// 确定性注入：假时钟 Date.now 受控推进 —— 在可注入缝（clickElement 的
//   elementVerify.captureBefore / dragMouse 的 system.getScreenSize，两者皆位于
//   取证之后、时效闸之前）内推进 11s ⇒ 证据过期；不推进 ⇒ 新鲜对照。
// 全离线：假 system（派发计数器）/ 假 accessibility provider / 假 OCR 取证 /
//   假验收件 / 恒 fresh 假探针 —— 零真网络、零真截屏、零服务孵化。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Config } from '../src/config.ts';
import { approval, resetApproval } from '../src/approval.ts';
import { createApprovalFixture } from './lib/approvalFixture.ts';
import { journal } from '../src/journal.ts';
import { system } from '../src/system.ts';
import { setAccessibilityProvider, extractInteractiveElements } from '../src/uiExtractor.ts';
import { createClickElementTool, elementVerify } from '../src/tools/clickElement.ts';
import { createClickMouseTool } from '../src/tools/clickMouse.ts';
import { createDragMouseTool } from '../src/tools/dragMouse.ts';
import { notaryEvidence } from '../src/tools/clickMouse.ts';
import { setFreshnessPort, resetFreshnessProbe } from '../src/popupDetector.ts';
import type { BeforeState, CombinedEffect } from '../src/actionVerifier.ts';

type Executable = { execute: (a: unknown) => Promise<string> };
async function runJson(tool: unknown, args: unknown): Promise<any> {
  return JSON.parse(await (tool as Executable).execute(args));
}

// ─── 假件工坊 ───
const originalSystem = {
  clickMouse: system.clickMouse.bind(system),
  dragMouse: system.dragMouse.bind(system),
  getScreenSize: system.getScreenSize.bind(system),
};
const originalNotary = {
  readOcrLabel: notaryEvidence.readOcrLabel.bind(notaryEvidence),
  readStructuralName: notaryEvidence.readStructuralName.bind(notaryEvidence),
};
const originalVerify = {
  captureBefore: elementVerify.captureBefore,
  settleAndVerify: elementVerify.settleAndVerify,
};
const realNow = Date.now;
let fakeNow = 1_700_000_000_000;
let clicks = 0;
let drags = 0;

const { armOob, grantOob } = createApprovalFixture({ resetOnArm: true });
function grantedToken(desc: string): string {
  armOob();
  const pa = approval.request(desc);
  assert.equal(grantOob(pa.token), true, '令牌授予（带外码 fail-closed）');
  return pa.token;
}

function fakeEffect(detected: boolean): CombinedEffect {
  return {
    detected,
    screen: { effect_detected: detected, similarity_pct: detected ? 50 : 99.9, distance: detected ? 32 : 1 },
    region: null,
    scale: detected ? 'page-level' : 'none',
    afterBuffer: Buffer.alloc(0),
    afterHash: '',
    oscillation: null,
  };
}

beforeEach(() => {
  resetApproval();
  journal.reset();
  clicks = 0; drags = 0;
  fakeNow = 1_700_000_000_000;
  Date.now = () => fakeNow;
  system.clickMouse = async () => { clicks++; };
  system.dragMouse = async () => { drags++; };
  system.getScreenSize = async () => ({ width: 1920, height: 1080 });
  // 恒 fresh 假探针（clickElement 接地探针过闸；dragMouse 无探针不涉及）
  setFreshnessPort({ groundingHash: () => 'a'.repeat(64), captureCurrentHash: async () => 'a'.repeat(64) });
  setAccessibilityProvider(async () => ({
    children: [
      { role: 'button', name: '删除全部', rect: { x: 400, y: 500, width: 100, height: 40 } },
      { role: 'button', name: '保存设置', rect: { x: 700, y: 500, width: 100, height: 40 } },
    ],
  }));
  notaryEvidence.readStructuralName = async () => null;
  elementVerify.settleAndVerify = async (): Promise<CombinedEffect> => fakeEffect(true);
});

afterEach(() => {
  Date.now = realNow;
  system.clickMouse = originalSystem.clickMouse;
  system.dragMouse = originalSystem.dragMouse;
  system.getScreenSize = originalSystem.getScreenSize;
  notaryEvidence.readOcrLabel = originalNotary.readOcrLabel;
  notaryEvidence.readStructuralName = originalNotary.readStructuralName;
  elementVerify.captureBefore = originalVerify.captureBefore;
  elementVerify.settleAndVerify = originalVerify.settleAndVerify;
  setAccessibilityProvider(null as any);
  resetFreshnessProbe();
});

// click_element 工具配置：公证锁开 + OCR 通道开 + 验证开（captureBefore 是时钟推进缝）
const elCfg = {
  enableApprovalGate: true,
  dangerPatterns: 'send,发送,delete,删除,pay,支付',
  enableRiskGate: false,
  riskPatterns: '',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  enableNotarizationLock: true,
  notarySemanticHandshake: true,
  enableOcr: true,
  ocrLang: 'eng',
  verifyActions: true,
  dryRun: false,
  allowUnverifiedDangerous: false,
  adaptiveSettle: false,
  actionSettleMs: 1,
  noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0.15,
  physicsRules: '',
  intentVerify: false,
  autoRemember: false,
  enableInteractivityProbe: false,
  enableJournal: true,
} as unknown as Config;

// drag_mouse 工具配置：公证锁开 + OCR 通道开（落点取证）+ 验证关（getScreenSize 是时钟推进缝）
const dragCfg = {
  enableApprovalGate: true,
  dangerPatterns: 'send,发送,delete,删除,pay,支付',
  enableRiskGate: true,
  riskPatterns: '',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  enableNotarizationLock: true,
  notarySemanticHandshake: true,
  enableOcr: true,
  verifyActions: false,
  dryRun: false,
  adaptiveSettle: false,
  actionSettleMs: 1,
  noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0.15,
} as unknown as Config;

const DRAG_ARGS = { startX: 0.1, startY: 0.1, endX: 0.5, endY: 0.5, target_description: '拖到删除区' };

async function currentDeleteElementId(): Promise<number> {
  const el = (await extractInteractiveElements()).find(e => e.name === '删除全部');
  assert.ok(el, '当前 provider 必须提供目标元素');
  return el.id;
}

// ═══ click_element：证据时效闸 ═══

test('D-G37①: click_element 过期公证证据 ⇒ 派发前 fail-closed 拒绝（令牌未烧，物理零派发）', async () => {
  notaryEvidence.readOcrLabel = async () => '删除全部'; // 与元素名一致 ⇒ 握手过、证据在场
  // captureBefore 位于取证之后、时效闸之前 —— 推进 11s 使证据过期
  elementVerify.captureBefore = async (): Promise<BeforeState> => {
    fakeNow += 11_000;
    return { screen: 'ab', region: null, focus: null };
  };
  const tool = createClickElementTool(elCfg);
  const token = grantedToken('点击「删除全部」清空列表');
  const id = await currentDeleteElementId();
  const out = await runJson(tool, { id, approval_token: token });
  assert.equal(out.status, 'ACTION_REQUIRED', '过期证据 ⇒ 拒绝派发');
  assert.equal(out.state_anchor.reason, 'notary-evidence-stale', '结构化归因：证据过期作废');
  assert.equal(out.state_anchor.element_id, id, '锚点方言保持（element_id 键）');
  assert.match(out.next_step, /RETRY/i, '重试指引：重新取证（令牌未烧）');
  assert.equal(clicks, 0, '物理点击未派发');
  assert.equal(approval.validate(token), true, '令牌未烧（阻断在预留之前）');
  assert.equal(approval.status(token).attempts, 0, '无预留即无计数');
});

test('D-G37②: click_element 过期证据不受 allowUnverifiedDangerous 逃生门豁免（阳性失效发现，同 drifted 律）', async () => {
  notaryEvidence.readOcrLabel = async () => '删除全部';
  elementVerify.captureBefore = async (): Promise<BeforeState> => {
    fakeNow += 11_000;
    return { screen: 'ab', region: null, focus: null };
  };
  const escaped = createClickElementTool({ ...elCfg, allowUnverifiedDangerous: true } as unknown as Config);
  const token = grantedToken('点击「删除全部」清空列表');
  const id = await currentDeleteElementId();
  const out = await runJson(escaped, { id, approval_token: token });
  assert.equal(out.status, 'ACTION_REQUIRED', '逃生门不豁免过期证据（与 degraded 探针缺席不同）');
  assert.equal(out.state_anchor.reason, 'notary-evidence-stale');
  assert.equal(clicks, 0, '物理零派发');
  assert.equal(approval.validate(token), true, '令牌未烧');
});

test('D-G37③: click_element 新鲜证据（龄 ≤ 10s）⇒ 闸放行，旧派发/验收语义零回归', async () => {
  notaryEvidence.readOcrLabel = async () => '删除全部';
  // captureBefore 不推进时钟 ⇒ 证据龄 0 ⇒ 时效闸放行
  elementVerify.captureBefore = async (): Promise<BeforeState> => ({ screen: 'ab', region: null, focus: null });
  const tool = createClickElementTool(elCfg);
  const token = grantedToken('点击「删除全部」清空列表');
  const id = await currentDeleteElementId();
  const out = await runJson(tool, { id, approval_token: token });
  assert.equal(out.status, 'SUCCESS', '新鲜证据 ⇒ 正常派发');
  assert.equal(clicks, 1, '物理点击恰一次');
  assert.equal(out.state_anchor.acceptance.verdict, 'verified', '验收式消费照走（世界变化被验证）');
  assert.equal(approval.validate(token), false, '验证通过 ⇒ 令牌焚毁');
});

test('D-G181：click_mouse 像素换算几何必须贯穿到最终物理派发', async t => {
  const seen: unknown[] = [];
  const expected = { width: 1920, height: 1080, displayKey: '["screen",0,0,1920,1080,true]' };
  system.getScreenSize = async (fresh?: boolean) => {
    assert.equal(fresh, true, '工具层必须捕获实时显示器布局身份');
    return expected;
  };
  system.clickMouse = async (...args: unknown[]) => { seen.push(args[5]); };
  const cfg = {
    ...elCfg,
    verifyActions: false,
    enableNotarizationLock: false,
    enableJournal: false,
    allowUnverifiedDangerous: true,
  } as unknown as Config;
  const out = await runJson(createClickMouseTool(cfg), { x: 0.5, y: 0.5, target_description: '打开文件菜单' });
  assert.equal(out.status, 'SUCCESS');
  assert.deepEqual(seen, [expected]);
});

test('D-G181：drag_mouse 像素换算几何必须贯穿到最终物理派发', async () => {
  const seen: unknown[] = [];
  const expected = { width: 1920, height: 1080, displayKey: '["screen",0,0,1920,1080,true]' };
  system.getScreenSize = async (fresh?: boolean) => {
    assert.equal(fresh, true, '工具层必须捕获实时显示器布局身份');
    return expected;
  };
  system.dragMouse = async (...args: unknown[]) => { seen.push(args[3]); };
  const cfg = {
    ...dragCfg,
    enableNotarizationLock: false,
    enableApprovalGate: false,
    allowUnverifiedDangerous: true,
  } as unknown as Config;
  const out = await runJson(createDragMouseTool(cfg), { ...DRAG_ARGS, target_description: '拖到文件夹' });
  assert.equal(out.status, 'SUCCESS');
  assert.deepEqual(seen, [expected]);
});

// ═══ drag_mouse：证据时效闸 ═══

test('D-G37④: drag_mouse 过期落点公证证据 ⇒ 派发前 fail-closed 拒绝（令牌未烧，物理零拖拽）', async () => {
  notaryEvidence.readOcrLabel = async () => '拖到删除区'; // 落点实读与描述一致 ⇒ 握手过、危险在场
  // getScreenSize 位于取证之后、时效闸之前 —— 推进 11s 使证据过期
  system.getScreenSize = async () => { fakeNow += 11_000; return { width: 1920, height: 1080 }; };
  const tool = createDragMouseTool({ ...dragCfg, verifyActions: true, allowUnverifiedDangerous: false } as unknown as Config);
  const token = grantedToken('把 report.doc 拖到删除区');
  const out = await runJson(tool, { ...DRAG_ARGS, approval_token: token });
  assert.equal(out.status, 'ACTION_REQUIRED', '过期证据 ⇒ 拒绝派发');
  assert.equal(out.state_anchor.reason, 'notary-evidence-stale', '结构化归因：证据过期作废');
  assert.match(out.next_step, /RETRY/i, '重试指引：重新取证（令牌未烧）');
  assert.equal(drags, 0, '物理拖拽未派发');
  assert.equal(approval.validate(token), true, '令牌未烧（阻断在预留之前）');
  assert.equal(approval.status(token).attempts, 0, '无预留即无计数');
});

test('D-G37⑤: drag_mouse 新鲜落点证据 ⇒ 闸放行，旧派发/结算语义零回归', async () => {
  notaryEvidence.readOcrLabel = async () => '拖到删除区';
  // getScreenSize 不推进时钟 ⇒ 证据龄 0 ⇒ 时效闸放行
  const tool = createDragMouseTool({ ...dragCfg, allowUnverifiedDangerous: true } as unknown as Config);
  const token = grantedToken('把 report.doc 拖到删除区');
  const out = await runJson(tool, { ...DRAG_ARGS, approval_token: token });
  assert.equal(out.status, 'SUCCESS', '新鲜证据 ⇒ 正常派发');
  assert.equal(drags, 1, '物理拖拽恰一次');
  assert.equal(out.state_anchor.acceptance.verdict, 'unverified-dispatch-consumed', '验证关 ⇒ 旧方言派发即消费');
  assert.equal(approval.validate(token), false, '步终焚毁');
});

// ═══ 源级金丝雀（Τ1-6 M3② 同律）：接线点 + 取证时刻记录点 + 归因 + 时序 ═══

test('D-G37⑥: click_element 源级取证 —— 时效闸消费点/取证时刻/归因在场，且先于 beginAttempt（令牌不烧）', () => {
  const src = readFileSync(new URL('../src/tools/clickElement.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('notaryEvidenceStale(notaryEvidenceAt, Date.now())'),
    ' freshness 块内消费 notaryEvidenceStale（派发前、dangerous+token 面）');
  assert.ok(src.includes('notaryEvidenceAt = Date.now()'), '取证成功时记录时刻（证据在场才有值）');
  assert.ok(src.includes("'notary-evidence-stale'"), '过期拒绝的结构化归因在案');
  const gateIdx = src.indexOf('notaryEvidenceStale(notaryEvidenceAt');
  const reserveIdx = src.indexOf('reserveActionAttempt(');
  assert.ok(gateIdx >= 0 && reserveIdx > gateIdx, '时效闸先于 Action Spine 预留（阻断在预留/派发之前 —— 令牌不烧）');
});

test('D-G37⑦: drag_mouse 源级取证 —— 时效闸消费点/取证时刻/归因在场，且先于 beginAttempt（令牌不烧）', () => {
  const src = readFileSync(new URL('../src/tools/dragMouse.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('notaryEvidenceStale(notaryEvidenceAt, Date.now())'),
    '派发前消费 notaryEvidenceStale（dangerous+token 面）');
  assert.ok(src.includes('notaryEvidenceAt = Date.now()'), '落点取证成功时记录时刻');
  assert.ok(src.includes("'notary-evidence-stale'"), '过期拒绝的结构化归因在案');
  const gateIdx = src.indexOf('notaryEvidenceStale(notaryEvidenceAt');
  const reserveIdx = src.indexOf('reserveActionAttempt(');
  assert.ok(gateIdx >= 0 && reserveIdx > gateIdx, '时效闸先于 Action Spine 预留（阻断在预留/派发之前 —— 令牌不烧）');
});
