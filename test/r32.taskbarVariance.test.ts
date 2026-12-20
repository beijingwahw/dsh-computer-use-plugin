// test/r32.taskbarVariance.test.ts
// R32（任务栏自动隐藏方差收口）执法册：r22/r25/r31b 三遇 swipe-reveal 战役的
// 结构性治本。
//
// 病灶（r31b 实录，hist.jsonl seq26-116）：
//  ① 回执像素谎言（保真度）：click y=0.9998 在 2560×1600 屏上，python 派发侧
//     _normalize_to_pixel（input.py:374-377）按「min(round(y·h), h-1)」律落
//     1599 行（合法底行，任务栏被真实唤出），但 TS 回执侧 clickMouse.ts:964 用
//     无钳制的 Math.round 算出 1600 —— 越界像素被报给模型 ⇒ 模型从回执推得
//     「已越过底边」的错误地面真值，只能 y 值试错（0.995→0.997→0.9995→0.9998）
//     烧 12+ 步。
//  ② 环境地真不可见：任务栏 auto-hide 状态对模型完全不可感知 —— 模型用 zoom
//     探测四个屏幕边缘（seq61 顶/seq66 右）来推断「任务栏在所有边都自动隐藏」，
//     纯环境推理耗步；且「屏幕底行」没有任何可学习的坐标律。
//
// 治本立法：
//  R32-a 回执像素保真律：TS 回执的 absolute_pixels 镜像 python 派发律
//     max(0, min(round(·), N-1)) —— 回执永远报告物理层实际派发的像素；
//     中域（不触边）逐字节不变。y=1.0/x=1.0 从此成为可学习的「最后屏幕行/列」
//     原语（schema [0,1] 闭区间本就合法）。
//  R32-b 任务栏地真披露：python 侧 SHAppBarMessage(ABM_GETSTATE) +
//     Shell_TrayWnd 窗口矩形 ⇒ auto_hide/visible 地真；折入既有
//     /take_screenshot 响应（零新端点、零新能力映射 —— ΠΑΝ-25 面不变）；
//     TS 侧仅在病态（auto_hide 且当前不在屏）时于 state_anchor 披露
//     taskbar 块 + 揭示律 hint（move_mouse y=1.0 落最后屏幕行、光标驻留、
//     指针离带即复隐）。可见/未启用/通道缺席 ⇒ 键缺席（token 经济 + fail-open）。
//
//  诚实边界：hint 只教「揭示律」（环境事实 + 坐标律），不教任务步骤；地真来自
//  Win32 查询而非任务知识。drag 免责声明触雷（seq82/87「不涉及删除」被危险词
//  命中）系安全闸精度问题，另役立案（范围纪律，本役零触碰安全闸）。
//
//   A. 回执像素保真律（delta7 同款假件工坊）：
//      A1 click：边缘钳制（1.0/0.9998 → N-1）+ 派发像素一致 + 中域不变；
//      A2 drag：起终点同律。
//   B. 任务栏地真披露（假 captureScreenWithOverlay）：
//      B1 病态在场（auto_hide+不可见）⇒ taskbar 块 + hint 含揭示律；
//      B2 可见 ⇒ 键缺席；B3 通道缺席 ⇒ 键缺席；B4 未启用 ⇒ 键缺席。
//   P. python 契约（spawnSync 真解释器，deps-only venv 律 —— 不用 -I）：
//      P1 classify_taskbar 纯数学（在屏高度 ≥4px 阈 / 全离屏 / peek / None 臂）；
//      P2 taskbar_state() live 双臂（available ⇒ 键恰 {auto_hide,visible} 布尔
//         —— PII 律不出窗口文本；unavailable ⇒ reason 点名）。
//   D. 源级正则：钳制镜像×2 + hint 揭示律 + 路由折入 + 零新端点律。
// 全离线确定性：零真实 GUI（system/adapter 全打桩）、零网络。
import { patchSystem as installPatch } from './lib/systemPatch.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve as pathResolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import type { Config } from '../src/config.ts';
import { createClickMouseTool } from '../src/tools/clickMouse.ts';
import { createDragMouseTool } from '../src/tools/dragMouse.ts';
import { createTakeScreenshotTool } from '../src/tools/takeScreenshot.ts';
import { focusTracker } from '../src/focusTracker.ts';
import { _resetWindowFocusGuardForTest } from '../src/windowFocusGuard.ts';

type Exec = (a: unknown) => Promise<string>;
const exec = (t: unknown): Exec => (t as unknown as { execute: Exec }).execute;
async function runJson(t: unknown, args: unknown): Promise<any> {
  return JSON.parse(await exec(t)(args));
}

// ─── 假件工坊（delta7.acceptanceProbe 同款）───
const originalSystem = {
  clickMouse: system.clickMouse.bind(system),
  dragMouse: system.dragMouse.bind(system),
  getScreenSize: system.getScreenSize.bind(system),
  getMousePosition: system.getMousePosition.bind(system),
  getActiveDisplay: (system as unknown as Record<string, unknown>).getActiveDisplay as () => Promise<unknown>,
  captureScreenWithOverlay: (system as unknown as Record<string, unknown>).captureScreenWithOverlay as () => Promise<unknown>,
};
const patchSystem = installPatch<Record<string, unknown>>;
after(() => {
  backend._setAdapterForTests(null);
  const host = system as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(originalSystem)) host[k] = v;
  focusTracker.clear();
  _resetWindowFocusGuardForTest();
});

let TINY_JPEG = '';
async function castTinyJpeg(): Promise<void> {
  if (TINY_JPEG) return;
  const { default: sharp } = await import('sharp');
  TINY_JPEG = (await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 90, g: 90, b: 90 } },
  }).jpeg().toBuffer()).toString('base64');
}

/** 稳定指纹适配器（delta7 同款）：验证帧指纹恒定 ⇒ effect 判定路径可走通。 */
function steadyAdapter() {
  let n = -1;
  const at = (seq: string[]): string => seq[Math.min(Math.max(n, 0), seq.length - 1)];
  return {
    takeScreenshot: async () => {
      n++;
      return {
        ok: true as const,
        value: {
          transport: 'base64' as const, name: '', size: Buffer.from(TINY_JPEG, 'base64').length, shape: [1, 1, 3] as [number, number, number],
          dtype: 'uint8', stride: 0, format: 'png', width: 1, height: 1, captured_at: 1,
          image_base64: TINY_JPEG, dhash: at(['7777777777777777', '7777777777777777']),
          phash: null, region_dhash: at(['aaaaaaaaaaaaaaaa', 'aaaaaaaaaaaaaaaa']),
          unchanged: false, frame_id: null,
        },
      };
    },
  };
}

// 四工具共用干净配置（delta7 同款）：全闸关 + 验证开 + 非 settle。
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

// ═══ A：回执像素保真律 ═══

test('R32-A1: click 回执像素镜像 python 派发律 —— 边缘钳到 N-1、派发一致、中域不变', async () => {
  await castTinyJpeg();
  const dispatched: Array<{ x: number; y: number }> = [];
  patchSystem({
    clickMouse: async (x: number, y: number) => { dispatched.push({ x, y }); },
    getScreenSize: async () => ({ width: 2560, height: 1600 }), // r31b 实录屏
    getMousePosition: async () => ({ x: 1280, y: 800 }),
  });
  backend._setAdapterForTests(steadyAdapter() as never);
  // [输入 y, 期望回执/派发 py, 法条注]（2560×1600：底行 = 1599、右列 = 2559）
  const cases: Array<{ x: number; y: number; wantPx: number; wantPy: number; law: string }> = [
    { x: 0.5, y: 1.0, wantPx: 1280, wantPy: 1599, law: 'y=1.0 ⇒ 最后屏幕行（r31b seq102 形：旧回执谎报 1600）' },
    { x: 0.5, y: 0.9998, wantPx: 1280, wantPy: 1599, law: 'round 溢出行钳到 1599（r31b 实录值）' },
    { x: 1.0, y: 0.5, wantPx: 2559, wantPy: 800, law: 'x=1.0 ⇒ 最后屏幕列（对称律）' },
    { x: 0.5, y: 0.997, wantPx: 1280, wantPy: 1595, law: '中域逐字节不变（0.997×1600=1595.2 ⇒ 1595）' },
    { x: 0.0, y: 0.0, wantPx: 0, wantPy: 0, law: '原点角不动（低侧钳制无操作）' },
  ];
  for (const c of cases) {
    const out = await runJson(createClickMouseTool(CFG), { x: c.x, y: c.y, target_description: 'edge probe' });
    assert.equal(out.status, 'SUCCESS', `(${c.x},${c.y}) 工具照常成功`);
    assert.equal(out.state_anchor.absolute_pixels.x, c.wantPx, `${c.law}：回执 x`);
    assert.equal(out.state_anchor.absolute_pixels.y, c.wantPy, `${c.law}：回执 y`);
    const d = dispatched[dispatched.length - 1];
    assert.equal(d.x, c.wantPx, `${c.law}：派发像素与回执一致（保真律）`);
    assert.equal(d.y, c.wantPy, `${c.law}：派发像素与回执一致（保真律）`);
  }
});

test('R32-A2: drag 回执起终点像素同律 —— endY=1.0 钳到 1599、startX=1.0 钳到 2559、中域不变', async () => {
  await castTinyJpeg();
  const dispatched: Array<{ sx: number; sy: number; ex: number; ey: number }> = [];
  patchSystem({
    dragMouse: async (start: { x: number; y: number }, end: { x: number; y: number }) => {
      dispatched.push({ sx: start.x, sy: start.y, ex: end.x, ey: end.y });
    },
    getScreenSize: async () => ({ width: 2560, height: 1600 }),
    getMousePosition: async () => ({ x: 1280, y: 800 }),
  });
  backend._setAdapterForTests(steadyAdapter() as never);
  // r31b seq81 实录形：沿底边水平扫（startY=0.997, endY=0.997）—— 修复后模型
  // 可直接用 endY=1.0 表达「最后屏幕行」。
  const out = await runJson(createDragMouseTool(CFG), {
    startX: 1.0, startY: 0.997, endX: 0.03, endY: 1.0,
    target_description: '沿屏幕底部空白边缘水平扫动',
  });
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.absolute_pixels.start.x, 2559, 'startX=1.0 ⇒ 2559（最后屏幕列）');
  assert.equal(out.state_anchor.absolute_pixels.start.y, 1595, 'startY=0.997 中域不变');
  assert.equal(out.state_anchor.absolute_pixels.end.x, Math.round(0.03 * 2560), 'endX 中域不变（76.8⇒77）');
  assert.equal(out.state_anchor.absolute_pixels.end.y, 1599, 'endY=1.0 ⇒ 1599（最后屏幕行）');
  const d = dispatched[dispatched.length - 1];
  assert.equal(d.ey, 1599, '派发像素与回执一致（保真律）');
  assert.equal(d.sx, 2559, '派发像素与回执一致（保真律）');
});

// ═══ B：任务栏地真披露 ═══

const SHOT_CFG = {
  compressWidth: 1440, jpegQuality: 75, gridDivisions: 10,
  maxImageCount: 9, maxContextImageKb: 4096,
  enableElementIdMode: false, enableQuantumSense: false,
  enableOcr: false, popupKeywords: '', ocrLang: 'eng',
  stableScreenDistance: 3,
} as unknown as Config;

/** 假 captureScreenWithOverlay（epochF 同款）+ 可编程 taskbar 字段。 */
function shotSystem(taskbar: unknown): Record<string, unknown> {
  return {
    getActiveDisplay: async () => ({ name: 'Primary', x: 0, y: 0, width: 2560, height: 1600 }),
    getMousePosition: async () => ({ x: 1280, y: 800 }),
    getScreenSize: async () => ({ width: 2560, height: 1600 }),
    captureScreenWithOverlay: async () => ({
      buffer: Buffer.from(TINY_JPEG, 'base64'), width: 4, height: 4,
      dhash: '0011223344556677', phash: null, regionDhash: null,
      unchanged: false, frameId: null, transport: 'base64', salience: null,
      ...(taskbar === undefined ? {} : { taskbar }),
    }),
  };
}

test('R32-B1: 病态在场（auto_hide 且不可见）⇒ taskbar 块 + hint 含揭示律', async () => {
  await castTinyJpeg();
  patchSystem(shotSystem({ auto_hide: true, visible: false }));
  backend._setAdapterForTests(steadyAdapter() as never);
  const out = await runJson(createTakeScreenshotTool(SHOT_CFG), {});
  assert.equal(out.status, 'SUCCESS');
  const tb = out.state_anchor.taskbar;
  assert.equal(tb.auto_hide, true, '地真直传：auto_hide');
  assert.equal(tb.visible, false, '地真直传：visible');
  // hint 必须教「揭示律」：无点击移动 + 底行原语 + 驻留语义
  assert.match(tb.hint, /move_mouse/, 'hint 点名无点击 move_mouse');
  assert.doesNotMatch(tb.hint, /click_mouse/, '揭示任务栏不得引导点击，避免公证/静态文本闸');
  assert.match(tb.hint, /without clicking/i, 'hint 明确绝不按下按钮');
  assert.match(tb.hint, /y=1\.0/, 'hint 给出底行原语 y=1.0');
  assert.match(tb.hint, /last screen row/i, 'hint 讲明 y=1.0 = 最后屏幕行（坐标律）');
  assert.match(tb.hint, /pointer|cursor/i, 'hint 讲明光标驻留语义（揭示保持条件）');
});

test('R32-B2: 任务栏可见 ⇒ 键缺席（token 经济：病态才披露）', async () => {
  await castTinyJpeg();
  patchSystem(shotSystem({ auto_hide: true, visible: true }));
  backend._setAdapterForTests(steadyAdapter() as never);
  const out = await runJson(createTakeScreenshotTool(SHOT_CFG), {});
  assert.equal(out.status, 'SUCCESS');
  assert.equal('taskbar' in out.state_anchor, false, '可见 ⇒ 模型在图里看得见任务栏，无需字节');
});

test('R32-B3: 通道缺席（taskbar 字段 undefined）⇒ 键缺席（fail-open）', async () => {
  await castTinyJpeg();
  patchSystem(shotSystem(undefined));
  backend._setAdapterForTests(steadyAdapter() as never);
  const out = await runJson(createTakeScreenshotTool(SHOT_CFG), {});
  assert.equal(out.status, 'SUCCESS');
  assert.equal('taskbar' in out.state_anchor, false, '地真通道缺席 ⇒ 静默降级（旧机器/旧服务零回归）');
});

test('R32-B4: 未启用 auto_hide ⇒ 键缺席（常置任务栏非病态）', async () => {
  await castTinyJpeg();
  patchSystem(shotSystem({ auto_hide: false, visible: true }));
  backend._setAdapterForTests(steadyAdapter() as never);
  const out = await runJson(createTakeScreenshotTool(SHOT_CFG), {});
  assert.equal(out.status, 'SUCCESS');
  assert.equal('taskbar' in out.state_anchor, false, 'auto_hide=false ⇒ 任务栏恒在屏，无从误导');
});

// ═══ P：python 契约（spawnSync 真解释器）═══

const ROOT = pathResolve(fileURLToPath(new URL('..', import.meta.url)));
function py(code: string): { status: number; stdout: string; stderr: string } {
  // 不用 -I（剥 PYTHONPATH —— deps-only venv 律，R31 教训在注）。
  const r = spawnSync(
    process.env.DSH_PYTHON ?? 'python',
    ['-c', code],
    { cwd: ROOT, env: { ...process.env, PYTHONPATH: pathResolve(ROOT, 'python_service') }, encoding: 'utf8' },
  );
  return { status: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

test('R32-P1: classify_taskbar 纯数学 —— 在屏高度 ≥4px 阈 / 全离屏 / peek / None 臂', () => {
  const r = py([
    'from dsh_physical.taskbar import classify_taskbar',
    'import json',
    'cases = [',
    // (autohide, rect(l,t,r,b), w, h) → 期望 visible
    "  (True,  (0, 1548, 2560, 1600), 2560, 1600, True),   # 唤出：52px 在屏",
    "  (True,  (0, 1600, 2560, 1660), 2560, 1600, False),  # 全离屏（隐藏常态）",
    "  (True,  (0, 1598, 2560, 1658), 2560, 1600, False),  # 2px peek < 4px 阈 ⇒ 隐藏",
    "  (True,  None, 2560, 1600, False),                   # 窗口缺席 ⇒ 不在屏",
    "  (False, (0, 1548, 2560, 1600), 2560, 1600, True),   # 常置任务栏",
    ']',
    'out = []',
    'for ah, rect, w, h, want in cases:',
    '    r = classify_taskbar(ah, rect, w, h)',
    '    assert r["auto_hide"] is ah, (r, ah)',
    '    assert r["visible"] is want, (r, want)',
    '    out.append(r)',
    'print(json.dumps(out))',
  ].join('\n'));
  assert.equal(r.status, 0, `py 退出码 0（stderr: ${r.stderr.slice(0, 300)}）`);
});

test('R32-P2: taskbar_state() live 契约 —— available ⇒ 键集恰布尔两员（PII 律零窗口文本）；缺席 ⇒ reason', () => {
  const r = py([
    'from dsh_physical.taskbar import taskbar_state',
    'import json',
    'r = taskbar_state()',
    'assert isinstance(r, dict), type(r)',
    "if r.get('available'):",
    "    assert set(r.keys()) == {'available', 'auto_hide', 'visible'}, r",
    "    assert isinstance(r['auto_hide'], bool) and isinstance(r['visible'], bool), r",
    'else:',
    "    assert isinstance(r.get('reason'), str) and r['reason'], r",
    'print(json.dumps(r))',
  ].join('\n'));
  assert.equal(r.status, 0, `py 退出码 0（stderr: ${r.stderr.slice(0, 400)}）`);
});

// ═══ D：源级正则（接线说明书在册）═══

test('R32-D: 钳制镜像×2 + hint 揭示律 + 路由折入 + 零新端点律', () => {
  const clickSrc = readFileSync(new URL('../src/tools/clickMouse.ts', import.meta.url), 'utf8');
  assert.match(clickSrc, /Math\.min\(Math\.round\(x \* size\.width\), size\.width - 1\)/,
    'clickMouse 像素钳制镜像（x 臂）');
  assert.match(clickSrc, /Math\.min\(Math\.round\(y \* size\.height\), size\.height - 1\)/,
    'clickMouse 像素钳制镜像（y 臂）');

  const dragSrc = readFileSync(new URL('../src/tools/dragMouse.ts', import.meta.url), 'utf8');
  assert.match(dragSrc, /Math\.min\(Math\.round\(v \* n\), n - 1\)/,
    'dragMouse 像素钳制镜像（clampPx 律体）');
  assert.match(dragSrc, /clampPx\(endY, size\.height\)/, 'dragMouse 终点 y 钳制接线');

  const shotSrc = readFileSync(new URL('../src/tools/takeScreenshot.ts', import.meta.url), 'utf8');
  assert.match(shotSrc, /taskbar/, 'takeScreenshot 披露接线');
  assert.match(shotSrc, /last screen row/i, 'hint 揭示律话术在册');

  const routesSrc = readFileSync(new URL('../python_service/dsh_physical/routes.py', import.meta.url), 'utf8');
  assert.match(routesSrc, /from \.taskbar import|taskbar_state\(\)/, '/take_screenshot 响应折入地真');
  assert.doesNotMatch(routesSrc, /@router\.(get|post)\("\/taskbar/,
    '零新端点律：地真搭既有 /take_screenshot 车 ride（ΠΑΝ-25 能力面零增量）');

  const tbSrc = readFileSync(new URL('../python_service/dsh_physical/taskbar.py', import.meta.url), 'utf8');
  assert.match(tbSrc, /Shell_TrayWnd/, '任务栏窗口类名在册');
  assert.match(tbSrc, /ABS_AUTOHIDE/, 'auto-hide 状态旗在册');
  assert.match(tbSrc, /ABM_GETSTATE/, 'SHAppBarMessage 查询在册');
  assert.match(tbSrc, /ensure_process_dpi_awareness\(\)/, 'DPI 感知必须在几何查询前锁定');
  assert.match(tbSrc, /FindWindowW\(_SHELL_TRAY_WND, None\)/, 'FindWindowW 参数顺序：类名在前、窗口标题在后');
});
