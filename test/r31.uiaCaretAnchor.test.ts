// test/r31.uiaCaretAnchor.test.ts
// R31（D-G80 伪锚阶梯治本 · r25 step40 实录）执法册：UIA 焦点元素 rect 作
// type_text 验证区 caret 锚。
//
// 病灶（r25 step40 WARNING 实录）：保存对话框自动聚焦文件名框 —— 无点击记账、
// 无 switch_window 记账 ⇒ 锚定阶梯（click-tracked > window-center-pseudo）空手
// ⇒ 兜底落到鼠标位 ⇒ 验证区与真光标无关（「verified region centered on the
// CURRENT MOUSE POSITION」）⇒ 合规模型陷入复核循环烧尽任务时钟（30min 超时败因
// 链的一环）。
//
// 治本立法：阶梯空手时，UIA GetFocusedControl 的包围盒（= 光标所在控件）是真
// 锚 —— 物理像素矩形在服务侧归一化（J 纪元坐标方言），TS 侧取 rect 中心作验证
// 区焦点。优先级律：uia-focused-element > click-tracked > window-center-pseudo
// > mouse-position（UIA 是当前真实焦点；点击/伪锚只作通道缺席时的降级）。
//
//   A. 阶梯语义（mock system/adapter，anab2 同款机械）：
//      A1 空手+UIA 可用 ⇒ 锚区=rect 中心 + focus_source/verification_anchor
//         双披露 + 鼠标零探测；
//      A2 UIA 缺席（null）⇒ 鼠标兜底逐字节保持（ANB2-B2 同型回归钉）；
//      A3 退化 rect（零宽/NaN/越界）⇒ 视同缺席落鼠标；
//      A4 点击记账在场 + UIA 可用 ⇒ UIA 当前焦点优先（r27 误报根治）；
//      A5 伪锚在场 + UIA 可用 ⇒ UIA 当前焦点优先；
//      A6 UIA 缺席 + 点击记账在场 ⇒ click-tracked 降级；
//      A7 UIA 缺席 + 伪锚在场 ⇒ window-center-pseudo 降级；
//   P. python 侧契约（spawnSync 真解释器，deps-only venv 律）：
//      P1 normalize_rect 纯数学（像素→归一化，钳域）；
//      P2 focused_element_rect() live 契约（双臂：available 带正尺寸整数矩形 /
//         unavailable 带 reason —— 桌面/无头两环境皆确定）；
//      P3 uiautomation 缺席臂（sys.modules 毒桩 ⇒ available=False + reason 点名）；
//   D. 源级正则：rung 在鼠标兜底之前 + 回执词典含 'uia-focused-element'。
// 全离线确定性：零 GUI（UIA 面全 mock）、零网络。
import { patchSystem as installPatch } from './lib/systemPatch.ts';
import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve as pathResolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { system } from '../src/system.ts';
import type { Config } from '../src/config.ts';
import * as backend from '../src/physicalBackend.ts';
import { focusTracker } from '../src/focusTracker.ts';
import { recordTargetWindow, _resetWindowFocusGuardForTest } from '../src/windowFocusGuard.ts';
import { createTypeTextTool } from '../src/tools/typeText.ts';

type Exec = (a: unknown) => Promise<string>;
const exec = (t: unknown): Exec => (t as unknown as { execute: Exec }).execute;
async function runJson(t: unknown, args: unknown): Promise<any> {
  return JSON.parse(await exec(t)(args));
}

const CFG = {
  maxTextLength: 1000, focusMaxAgeMs: 60_000,
  enableRiskGate: false, riskPatterns: '', enableApprovalGate: false, dangerPatterns: '',
  verifyActions: true, dryRun: false, adaptiveSettle: false, actionSettleMs: 1,
  noopSimilarityThreshold: 0.97, regionVerifyRadius: 0.15, enableOcr: false,
} as unknown as Config;

// ─── 假件工坊（anab2 同款：system 补丁 + mock 物理端口）───

const originalSystem = {
  typeText: system.typeText.bind(system),
  getMousePosition: (system as unknown as Record<string, unknown>).getMousePosition as () => Promise<{ x: number; y: number }>,
  getScreenSize: system.getScreenSize.bind(system),
  ...(typeof (system as unknown as Record<string, unknown>).getFocusedElementRect === 'function'
    ? { getFocusedElementRect: (system as unknown as Record<string, unknown>).getFocusedElementRect }
    : {}),
} as Record<string, unknown>;
let mouseProbes = 0;
let uiaProbes = 0;
const patchSystem = installPatch<Record<string, unknown>>;

interface CapFrame { screen: string; region: string }
interface MockPort {
  reqs: Array<{ wantRegionHash?: { x: number; y: number; r: number } }>;
}
function mockAdapter(frames: CapFrame[]): MockPort {
  const reqs: MockPort['reqs'] = [];
  let n = 0;
  backend._setAdapterForTests({
    takeScreenshot: async (req: MockPort['reqs'][number]) => {
      reqs.push(req);
      const f = frames[Math.min(n, frames.length - 1)];
      n++;
      return {
        ok: true as const,
        value: {
          transport: 'base64' as const, name: '', size: 0, shape: [1, 1, 3] as [number, number, number],
          dtype: 'uint8', stride: 0, format: 'png', width: 1, height: 1, captured_at: 1,
          image_base64: 'x', dhash: f.screen, phash: null, region_dhash: f.region,
          unchanged: false, frame_id: null,
        },
      };
    },
  } as never);
  return { reqs };
}

/** UIA 面桩：available 矩形 / null（通道缺席）。计数供零调用断言。 */
function uiaStub(rect: { x: number; y: number; width: number; height: number } | null): void {
  patchSystem({
    getFocusedElementRect: async () => {
      uiaProbes++;
      return rect === null ? null : { available: true, rect, control_type: 'EditControl' };
    },
  });
}

beforeEach(() => {
  focusTracker.clear();
  _resetWindowFocusGuardForTest();
  mouseProbes = 0;
  uiaProbes = 0;
});
afterEach(() => { backend._setAdapterForTests(null); });
after(() => {
  const host = system as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(originalSystem)) host[k] = v;
});

const MOUSE_AT = () => { mouseProbes++; return { x: 100, y: 100 }; };

// ═══ A：阶梯语义 ═══

test('R31-A1: 阶梯空手 + UIA 焦点矩形在场 ⇒ 锚区=rect 中心 + 双披露 + 鼠标零探测', async () => {
  const port = mockAdapter([{ screen: '7777777777777777', region: 'aaaaaaaaaaaaaaaa' }]);
  patchSystem({ typeText: async () => { /* noop */ }, getMousePosition: MOUSE_AT, getScreenSize: async () => ({ width: 1920, height: 1080 }) });
  uiaStub({ x: 0.3, y: 0.4, width: 0.2, height: 0.1 }); // 中心 (0.4, 0.45)
  const out = await runJson(createTypeTextTool(CFG), { text: 'C:\\dsh-bench\\test-runs\\playground\\smoke-k3-r31.txt' });
  assert.equal(out.status, 'SUCCESS');
  assert.equal(port.reqs[0]?.wantRegionHash?.x, 0.4, '验证区中心 x = 焦点矩形中心');
  assert.equal(port.reqs[0]?.wantRegionHash?.y, 0.45, '验证区中心 y = 焦点矩形中心');
  assert.equal(uiaProbes, 1, 'UIA 面恰一次探测');
  assert.equal(mouseProbes, 0, 'UIA 在场 ⇒ 鼠标兜底零探测（真锚优先于无信息代理）');
  assert.equal(out.state_anchor.effect.focus_source, 'uia-focused-element');
  assert.equal(out.state_anchor.effect.verification_anchor, 'uia-focused-element-rect');
  // noop 未证实 ⇒ 通用防盲打 WARNING 仍在（诚实律：UIA 锚是验证区锚，不是上屏证明）
  assert.match(out.action, /UNCONFIRMED|WARNING/);
});

test('R31-A2: UIA 缺席（null）⇒ 鼠标兜底旧路径逐字节保持（ANB2-B2 同型回归钉）', async () => {
  mockAdapter([{ screen: '7777777777777777', region: 'aaaaaaaaaaaaaaaa' }]);
  patchSystem({ typeText: async () => { /* noop */ }, getMousePosition: MOUSE_AT, getScreenSize: async () => ({ width: 1920, height: 1080 }) });
  uiaStub(null);
  const out = await runJson(createTypeTextTool(CFG), { text: 'ROW-2-EDITED-FULL' });
  assert.equal(out.state_anchor.effect.focus_source, 'mouse-position');
  assert.equal(out.state_anchor.effect.verification_anchor, undefined);
  assert.match(out.action, /CAVEAT: the verified region was centered on the CURRENT MOUSE POSITION/);
  assert.equal(uiaProbes, 1, 'UIA 面先探测后落兜底');
  assert.equal(mouseProbes, 1);
});

test('R31-A3: 退化矩形（零宽/NaN/越界）⇒ 视同缺席落鼠标兜底', async () => {
  mockAdapter([{ screen: '7777777777777777', region: 'aaaaaaaaaaaaaaaa' }]);
  patchSystem({ typeText: async () => { /* noop */ }, getMousePosition: MOUSE_AT, getScreenSize: async () => ({ width: 1920, height: 1080 }) });
  const degenerate: Array<{ x: number; y: number; width: number; height: number }> = [
    { x: 0.3, y: 0.4, width: 0, height: 0.1 },
    { x: Number.NaN, y: 0.4, width: 0.2, height: 0.1 },
    { x: 1.5, y: 0.4, width: 0.2, height: 0.1 },
  ];
  for (const rect of degenerate) {
    uiaStub(rect);
    mouseProbes = 0;
    const out = await runJson(createTypeTextTool(CFG), { text: 'ROW-2-EDITED-FULL' });
    assert.equal(out.state_anchor.effect.focus_source, 'mouse-position', `退化矩形 ${JSON.stringify(rect)} 不入锚`);
    assert.equal(mouseProbes, 1);
  }
});

test('R31-A4: 点击记账在场 + UIA 可用 ⇒ UIA 当前焦点优先（r27 误报根治）', async () => {
  const port = mockAdapter([{ screen: '7777777777777777', region: 'aaaaaaaaaaaaaaaa' }]);
  patchSystem({ typeText: async () => { /* noop */ }, getMousePosition: MOUSE_AT, getScreenSize: async () => ({ width: 1920, height: 1080 }) });
  uiaStub({ x: 0.3, y: 0.4, width: 0.2, height: 0.1 });
  focusTracker.set(0.7, 0.2); // 陈旧点击位：r27 中落在任务栏，不是当前搜索框
  const out = await runJson(createTypeTextTool(CFG), { text: 'ROW-2-EDITED-FULL' });
  assert.equal(out.state_anchor.effect.focus_source, 'uia-focused-element');
  assert.equal(port.reqs[0]?.wantRegionHash?.x, 0.4, '验证区跟随 UIA 当前焦点，不跟随陈旧点击位');
  assert.equal(port.reqs[0]?.wantRegionHash?.y, 0.45);
  assert.equal(uiaProbes, 1, 'UIA 当前焦点必须先于点击记账');
  assert.equal(mouseProbes, 0);
});

test('R31-A5: 窗口中心伪锚在场 + UIA 可用 ⇒ UIA 当前焦点优先', async () => {
  recordTargetWindow({ keyword: '记事本', matchedTitle: '无标题 - 记事本' });
  const port = mockAdapter([{ screen: '7777777777777777', region: 'aaaaaaaaaaaaaaaa' }]);
  patchSystem({ typeText: async () => { /* noop */ }, getMousePosition: MOUSE_AT, getScreenSize: async () => ({ width: 1920, height: 1080 }) });
  uiaStub({ x: 0.3, y: 0.4, width: 0.2, height: 0.1 });
  const out = await runJson(createTypeTextTool(CFG), { text: 'ROW-2-EDITED-FULL' });
  assert.equal(out.state_anchor.effect.focus_source, 'uia-focused-element');
  assert.equal(port.reqs[0]?.wantRegionHash?.x, 0.4);
  assert.equal(uiaProbes, 1, 'UIA 当前焦点必须先于窗口中心伪锚');
  assert.equal(mouseProbes, 0);
});

test('R31-A6: UIA 缺席 + 点击记账在场 ⇒ click-tracked 降级', async () => {
  const port = mockAdapter([{ screen: '7777777777777777', region: 'aaaaaaaaaaaaaaaa' }]);
  patchSystem({ typeText: async () => { /* noop */ }, getMousePosition: MOUSE_AT, getScreenSize: async () => ({ width: 1920, height: 1080 }) });
  uiaStub(null);
  focusTracker.set(0.7, 0.2);
  const out = await runJson(createTypeTextTool(CFG), { text: 'ROW-2-EDITED-FULL' });
  assert.equal(out.state_anchor.effect.focus_source, 'click-tracked');
  assert.equal(port.reqs[0]?.wantRegionHash?.x, 0.7);
  assert.equal(uiaProbes, 1);
  assert.equal(mouseProbes, 0);
});

test('R31-A7: UIA 缺席 + 窗口中心伪锚在场 ⇒ window-center-pseudo 降级', async () => {
  recordTargetWindow({ keyword: '记事本', matchedTitle: '无标题 - 记事本' });
  const port = mockAdapter([{ screen: '7777777777777777', region: 'aaaaaaaaaaaaaaaa' }]);
  patchSystem({ typeText: async () => { /* noop */ }, getMousePosition: MOUSE_AT, getScreenSize: async () => ({ width: 1920, height: 1080 }) });
  uiaStub(null);
  const out = await runJson(createTypeTextTool(CFG), { text: 'ROW-2-EDITED-FULL' });
  assert.equal(out.state_anchor.effect.focus_source, 'window-center-pseudo');
  assert.equal(port.reqs[0]?.wantRegionHash?.x, 0.5);
  assert.equal(uiaProbes, 1);
  assert.equal(mouseProbes, 0);
});

// ═══ P：python 侧契约（spawnSync 真解释器）═══

const ROOT = pathResolve(fileURLToPath(new URL('..', import.meta.url)));
function py(code: string): { status: number; stdout: string; stderr: string } {
  // 注意：不能用 -I（isolated 模式会剥 PYTHONPATH —— deps-only venv 律下包本体
  // 不装进解释器，必须经 PYTHONPATH 指向仓内 python_service；此处跑的是本仓
  // 可信代码）。DSH_PYTHON 优先（与全 suite 同律），缺席回退 PATH python。
  const r = spawnSync(
    process.env.DSH_PYTHON ?? 'python',
    ['-c', code],
    { cwd: ROOT, env: { ...process.env, PYTHONPATH: pathResolve(ROOT, 'python_service') }, encoding: 'utf8' },
  );
  return { status: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

test('R31-P1: normalize_rect 纯数学 —— 物理像素→归一化并钳域 [0,1]', () => {
  const r = py([
    'from dsh_physical.focus_rect import normalize_rect',
    'import json',
    'print(json.dumps([',
    "  normalize_rect({'left': 960, 'top': 540, 'width': 400, 'height': 200}, 1920, 1080),",
    "  normalize_rect({'left': 1900, 'top': 1000, 'width': 400, 'height': 200}, 1920, 1080),",
    "  normalize_rect({'left': -300, 'top': -120, 'width': 400, 'height': 200}, 1920, 1080),",
    ']))',
  ].join('\n'));
  assert.equal(r.status, 0, `py 退出码 0（stderr: ${r.stderr.slice(0, 300)}）`);
  const [a, b, c] = JSON.parse(r.stdout.trim());
  assert.ok(Math.abs(a.x - 0.5) < 1e-9 && Math.abs(a.y - 0.5) < 1e-9, `中心归一 (0.5,0.5)：${JSON.stringify(a)}`);
  assert.ok(Math.abs(a.width - 400 / 1920) < 1e-9 && Math.abs(a.height - 200 / 1080) < 1e-9);
  assert.ok(b.x <= 1 && b.y <= 1 && b.x + b.width <= 1 + 1e-9 && b.y + b.height <= 1 + 1e-9, `越界钳域：${JSON.stringify(b)}`);
  assert.deepEqual(c, { x: 0, y: 0, width: 100 / 1920, height: 80 / 1080 }, '多屏负坐标保留物理事实，归一化后钳域');
});

test('R31-P2: focused_element_rect() live 契约 —— 双臂皆确定（桌面 ⇒ available 正尺寸整数矩形；无头/无焦点 ⇒ unavailable 带 reason）', () => {
  const r = py([
    'from dsh_physical.focus_rect import focused_element_rect',
    'import json',
    'r = focused_element_rect()',
    'assert isinstance(r, dict), type(r)',
    "if r.get('available'):",
    "    rect = r['rect']",
    "    for k in ('left', 'top', 'width', 'height'):",
    '        assert isinstance(rect[k], int), (k, rect[k])',
    '    assert rect[\'width\'] > 0 and rect[\'height\'] > 0, rect',
    "else:",
    "    assert isinstance(r.get('reason'), str) and r['reason'], r",
    'print(json.dumps({\'available\': bool(r.get(\'available\'))}))',
  ].join('\n'));
  assert.equal(r.status, 0, `py 退出码 0（stderr: ${r.stderr.slice(0, 400)}）`);
  const v = JSON.parse(r.stdout.trim());
  assert.equal(typeof v.available, 'boolean');
});

test('R31-P3: uiautomation 缺席臂 —— sys.modules 毒桩 ⇒ available=False + reason 点名（诚实降级不炸）', () => {
  const r = py([
    'import sys',
    "sys.modules['uiautomation'] = None  # import 即 ImportError（库缺席同形）",
    'from dsh_physical.focus_rect import focused_element_rect',
    'import json',
    'r = focused_element_rect()',
    "assert r.get('available') is False, r",
    "assert 'uiautomation' in r.get('reason', ''), r",
    'print(json.dumps(r))',
  ].join('\n'));
  assert.equal(r.status, 0, `py 退出码 0（stderr: ${r.stderr.slice(0, 400)}）`);
});

// ═══ D：源级正则（接线说明书在册）═══

test('R31-D: typeText rung 在鼠标兜底之前 + 回执词典含 uia-focused-element', () => {
  const src = readFileSync(new URL('../src/tools/typeText.ts', import.meta.url), 'utf8');
  const iUia = src.indexOf('getFocusedElementRect');
  const iCaret = src.indexOf('resolveCaretAnchor(config.focusMaxAgeMs)');
  const iMouse = src.indexOf('CURRENT MOUSE POSITION');
  assert.ok(iUia >= 0, 'UIA rung 在 typeText 源内');
  assert.ok(iCaret > iUia, 'UIA 当前焦点必须先于 click-tracked/伪锚降级');
  assert.ok(iMouse > iUia, '鼠标兜底话术仍在（UIA rung 居前 —— 阶梯次序立法面）');
  assert.match(src, /'uia-focused-element'/, "focusSource 词典收录 'uia-focused-element'");
  assert.match(src, /uia-focused-element-rect/, 'verification_anchor 披露词在册');
});
