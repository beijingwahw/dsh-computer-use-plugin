// test/tel7.notaryStructural.test.ts
// ΤΕΛ-7（D-G65 c3 家族·真机 r4 实证）：公证语义握手白盒控件名佐证臂执法册。
//   根因（真机 smoke-k3-single-r4 seq69/74/79 实录）：click_mouse 公证语义握手
//   旧律单凭 OCR 邻域实读（ocrLabel）与模型描述比对。Windows Start 按钮是纯图标
//   （徽标无文字），OCR 在该点读到的是**邻区桌面图标**文本「CHOSE WorkBuddy HUB
//   千问 Qoder CN Q# 搜索」，而白盒控件名 structuralName=「开始」（UIA 点精确命中）
//   恰与描述相符 —— 旧律仍判 notary-mismatch 误拒正确点击。模型换 3 次措辞
//   （「任务栏中央的 Windows 开始按钮」/「「开始」按钮…」/「开始」）皆被拒，烧 4 步
//   + RPM 配额，助推 429 终止。actionGate.ts line ~240 注释早言「残余缝隙由白盒
//   控件名通道（目标级证据）承接」—— 但握手代码从未实际接入 structuralName（文档
//   意图未落代码）。本臂兑现该接线：OCR 不符将拒时，若点精确的白盒控件名与描述
//   印证（复用 notaryHandshake 同一模糊判据）⇒ 放行，记 handshake-structural-corroborated。
//   安全边界不弱化（fail-closed 三证）：① 危险执法四通道（含 structHit）先于本臂
//   （危险结构名仍触发审批域）；② 佐证非宽松旁路（normalizeForRisk 混淆免疫 + 词元
//   多数律同律）；③ 结构名缺席或不符 ⇒ 原 OCR mismatch 拒绝逐字保持。
// 全离线确定性：纯 assertActionAllowed 闸门面 + 注入 evidence（零真网络/截屏/服务）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { assertActionAllowed } from '../src/tools/actionGate.ts';

// 与 epochR 单元级闸门配置同方言（锁定开 + 握手开 + 中英危险词表）
const cfg = {
  enableApprovalGate: true,
  dangerPatterns: 'send,发送,delete,删除,pay,支付,uninstall,卸载',
  enableRiskGate: false,
  riskPatterns: '',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  enableNotarizationLock: true,
  notarySemanticHandshake: true,
} as unknown as Config;

// 真机 r4 实录的邻域 OCR 误读文本（Start 徽标点读到上方桌面图标 + 搜索框）
const R4_OCR = 'CHOSE WorkBuddy HUB 千问 Qoder CN Q# 搜索';

// ═══ ① 图标按钮误拒根除：OCR 读邻区文本，白盒控件名「开始」佐证描述 ⇒ 放行 ═══

test('ΤΕΛ-7①: Start 徽标——OCR 邻域误读 + structuralName=开始 佐证 desc=开始 ⇒ 放行（误拒根除）', () => {
  const d = assertActionAllowed('click_mouse', { target_description: '开始' }, cfg, {
    ocrLabel: R4_OCR, structuralName: '开始',
  });
  assert.equal(d.allowed, true, '白盒控件名印证描述 ⇒ 正确点击不再误拒（修复前 notary-mismatch）');
  assert.equal(d.notarization, 'engaged', '双通道在场，公证参与态 engaged');
  assert.match(d.notaryNote ?? '', /handshake-structural-corroborated/, '佐证臂注记透明化');
  assert.equal(d.dangerous, false);
});

// ═══ ② 真机 r4 三次被拒描述全部解误拒（结构名佐证，非措辞投机）═══

test('ΤΕΛ-7②: r4 三次被拒描述（长/中/短）经 structuralName=开始 佐证全部放行', () => {
  const descs = [
    '任务栏中央的 Windows 开始按钮(蓝色四格徽标)',
    '「开始」按钮(任务栏中央的 Windows 徽标,位于 搜索 框左侧)',
    '开始',
  ];
  for (const desc of descs) {
    const d = assertActionAllowed('click_mouse', { target_description: desc }, cfg, {
      ocrLabel: R4_OCR, structuralName: '开始',
    });
    assert.equal(d.allowed, true, `描述「${desc}」应经结构名佐证放行（修复前皆 notary-mismatch）`);
    assert.match(d.notaryNote ?? '', /handshake-structural-corroborated/);
  }
});

// ═══ ③ 零回归：结构名缺席 + OCR 不符 ⇒ 原 notary-mismatch 逐字保持 ═══

test('ΤΕΛ-7③: structuralName 缺席 + OCR 不符 ⇒ 仍 notary-mismatch（旧律零回归）', () => {
  const d = assertActionAllowed('click_mouse', { target_description: '菜单按钮' }, cfg, {
    ocrLabel: 'Subscribe Now', structuralName: null,
  });
  assert.equal(d.allowed, false);
  assert.equal(d.reason, 'notary-mismatch');
  assert.equal(d.requiresApproval, false, '重述可解，令牌不可解');
  assert.equal(d.notarization, 'engaged');
});

// ═══ ④ fail-closed：结构名在场但与描述不符 + OCR 不符 ⇒ 仍拒（真谎报/漂移）═══

test('ΤΕΛ-7④: structuralName 与描述不符 + OCR 不符 ⇒ 仍 notary-mismatch（佐证非旁路）', () => {
  const d = assertActionAllowed('click_mouse', { target_description: '菜单按钮设置' }, cfg, {
    ocrLabel: 'Subscribe Now', structuralName: '取消',
  });
  assert.equal(d.allowed, false, '结构名「取消」不印证「菜单按钮设置」⇒ 真不符仍拒');
  assert.equal(d.reason, 'notary-mismatch');
});

// ═══ ⑤ 危险执法先于佐证臂：危险结构名命中 ⇒ 审批域（佐证臂不豁免危险）═══

test('ΤΕΛ-7⑤: 描述无害但 structuralName=删除全部（危险）⇒ irreversible-action（四通道危险执法先于佐证）', () => {
  const d = assertActionAllowed('click_mouse', { target_description: '清空' }, cfg, {
    ocrLabel: '随机邻域文本', structuralName: '删除全部',
  });
  assert.equal(d.allowed, false, '危险结构名命中 ⇒ 需令牌，佐证臂不得豁免');
  assert.equal(d.reason, 'irreversible-action');
  assert.equal(d.requiresApproval, true);
  assert.equal(d.dangerSignalChannel, 'structural_name', '归因白盒通道（Ρ-4 同律）');
});

// ═══ ⑥ 英文图标按钮同律：structuralName=Start 佐证英文描述 ⇒ 放行 ═══

test('ΤΕΛ-7⑥: 英文图标——OCR 邻域误读 + structuralName=Start 佐证 desc=Start button ⇒ 放行', () => {
  const d = assertActionAllowed('click_mouse', { target_description: 'Start button' }, cfg, {
    ocrLabel: 'Weather News Feed', structuralName: 'Start',
  });
  assert.equal(d.allowed, true);
  assert.match(d.notaryNote ?? '', /handshake-structural-corroborated/);
});

// ═══ ⑦ 总开关关：完全旧路径（佐证臂不入场，notarization 键缺席）═══

test('ΤΕΛ-7⑦: enableNotarizationLock=false ⇒ 完全旧路径（evidence 无视，键不入场）', () => {
  const d = assertActionAllowed('click_mouse', { target_description: '开始' }, {
    ...cfg, enableNotarizationLock: false,
  } as unknown as Config, { ocrLabel: R4_OCR, structuralName: '开始' });
  assert.equal(d.allowed, true);
  assert.equal(d.notarization, undefined, '锁关 ⇒ notarization 键不入场（Ρ-3 同律）');
  assert.equal(d.notaryNote, undefined);
});