// test/r33.wanderingSuppression.test.ts
// R33（插件工具徘徊抑制 · 在案①）执法册：r27/r31 实录的 swarm_report /
// recall_ui 徘徊 —— 状态依赖型认知工具的「空手态」会话开始即可知，模型却须
// 付一次真调用才能学到（r27：swarm_report 出现在桌面任务里正是 76 工具面的
// 注意税；r31：recall_ui/swarm_report 重现；每步徘徊 ≈ 18s + 全往返 token ——
// r27 实录 10min 钳制档耗尽时刚到任务第 4 步）。diet 依法不摘插件件（R28 律）
// ⇒ 本役行为面收口：不摘工具，摘「为学状态而付的调用」。
//
// 立法三层：
//  R33-a 会话先验预告（one-shot）：take_screenshot 每会话首张截图一次性披露
//     session_priors（ui_memory_landmarks / swarm_crystals / swarm_federation_wired
//     —— 单例零成本聚合）+ 全空时转向注（直接观察即地面真值；先验只会随
//     行动积累）。一次性律：此后零字节（先验态会话内基本不变）。任一单例
//     故障 ⇒ 键缺席且不消费（fail-open，下帧重试）。
//  R33-b swarm_report 空手反重复转向：crystals=0 时 next_step 硬化 —— 本会话
//     无可挖、路由只随成功行动结晶、勿再调（旧文案「经验会自动结晶」反而
//     诱导等待/重探）。
//  R33-c recall_ui 空手转向硬化：零命中 next_step 补「remember_ui 存入前
//     恒空 —— 勿重复同查询」。
//  R33-d 描述指针（首调预防的常驻面）：两工具描述补「新会话从零开始 ——
//     调用前先看首张截图的 session_priors」—— 注意税的耐久削减。
//
// 诚实边界：预告的是**状态事实**（计数/接线态），非任务知识；非空状态下工具
// 照常合法（有地标/有结晶时 recall_ui/swarm_report 是真先验源，转向注缺席）。
//
//   A. take_screenshot 面会话先验预告（r32 同款假件工坊 + 单例打桩）：
//      A1 全空 ⇒ 计数三员 + 转向注；A2 一次性律（同会话第二张零字节、
//      新会话重新披露）；A3 非空 ⇒ 计数在场、转向注缺席；A4 单例故障 ⇒
//      键缺席且不消费（下帧重试律）。
//   B. swarm_report 空手反重复（crystals=0 ⇒ Do NOT re-call；非空 ⇒ 原文案）。
//   C. recall_ui 空手转向（零命中 ⇒ stays empty until remember_ui）。
//   D. 源级正则：预告接线 + 一次性 Set + 两描述指针 + 反重复话术在册。
// 全离线确定性：零真实 GUI、零网络（单例/adapter 全打桩）。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import type { Config } from '../src/config.ts';
import { uiMemory } from '../src/uiMemory.ts';
import { swarm } from '../src/swarm.ts';
import { createTakeScreenshotTool } from '../src/tools/takeScreenshot.ts';
import { createSwarmReportTool } from '../src/tools/cognitions.ts';
import { createRecallUiTool } from '../src/tools/uiMemoryTools.ts';

type Exec = (a: unknown, e?: unknown) => Promise<string>;
const execOf = (t: unknown): Exec => (t as unknown as { execute: Exec }).execute;

// ─── 假件工坊（r32 同款 + 单例打桩）───
const originalSystem = {
  getScreenSize: system.getScreenSize.bind(system),
  getMousePosition: system.getMousePosition.bind(system),
  getActiveDisplay: (system as unknown as Record<string, unknown>).getActiveDisplay as () => Promise<unknown>,
  captureScreenWithOverlay: (system as unknown as Record<string, unknown>).captureScreenWithOverlay as () => Promise<unknown>,
};
const originalUiDump = uiMemory.dump.bind(uiMemory);
const originalSwarmReport = swarm.report.bind(swarm);

let TINY_JPEG = '';
async function castTinyJpeg(): Promise<void> {
  if (TINY_JPEG) return;
  const { default: sharp } = await import('sharp');
  TINY_JPEG = (await sharp({
    // Each 7.5% popup inspection strip needs a nonzero integer pixel extent.
    create: { width: 40, height: 40, channels: 3, background: { r: 90, g: 90, b: 90 } },
  }).jpeg().toBuffer()).toString('base64');
}

const SHOT_CFG = {
  compressWidth: 1440, jpegQuality: 75, gridDivisions: 10,
  maxImageCount: 9, maxContextImageKb: 4096,
  enableElementIdMode: false, enableQuantumSense: false,
  enableOcr: false, popupKeywords: '', ocrLang: 'eng',
  stableScreenDistance: 3,
} as unknown as Config;

function shotSystem(): Record<string, unknown> {
  return {
    getActiveDisplay: async () => ({ name: 'Primary', x: 0, y: 0, width: 2560, height: 1600 }),
    getMousePosition: async () => ({ x: 1280, y: 800 }),
    getScreenSize: async () => ({ width: 2560, height: 1600 }),
    captureScreenWithOverlay: async () => ({
      buffer: Buffer.from(TINY_JPEG, 'base64'), width: 40, height: 40,
      dhash: '0011223344556677', phash: null, regionDhash: null,
      unchanged: false, frameId: null, transport: 'base64', salience: null,
    }),
  };
}

/** 单例桩：uiMemory.dump / swarm.report 按测试形状出队。 */
function stubSingletons(shape: {
  landmarks?: number;
  crystals?: number;
  wired?: boolean;
  swarmThrows?: boolean;
}): void {
  (uiMemory as unknown as Record<string, unknown>).dump = () =>
    ({ landmarks: new Array(shape.landmarks ?? 0).fill(null), nextId: 1 });
  (swarm as unknown as Record<string, unknown>).report = () => {
    if (shape.swarmThrows) throw new Error('census: 桩故障臂');
    return {
      crystals: shape.crystals ?? 0,
      topRoutes: [], driftModels: 0, lastSyncAt: 0, endpoint: '',
      federatedSkills: {
        wired: shape.wired ?? false, candidates: 0, dormant: 0, active: 0,
        localHits: 0, activations: 0, thompsonAttempts: 0, lastReceivedAt: 0,
      },
    };
  };
}

const restoreSingletons = (): void => {
  (uiMemory as unknown as Record<string, unknown>).dump = originalUiDump;
  (swarm as unknown as Record<string, unknown>).report = originalSwarmReport;
};

/** 会话执行：exec 面携带 agent.session.id（ΑΩ-R24 同源提取式）。 */
async function shotJson(sessionId: string): Promise<any> {
  return JSON.parse(await execOf(createTakeScreenshotTool(SHOT_CFG))({}, { agent: { session: { id: sessionId } } }));
}

// ─── 会话隔离：每用例独立会话键（一次性 Set 是模块级持留态）───
let sessionSeq = 0;
const freshSession = (): string => `r33-sess-${Date.now()}-${sessionSeq++}`;

beforeEach(async () => { await castTinyJpeg(); });
afterEach(() => {
  backend._setAdapterForTests(null);
  const host = system as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(originalSystem)) host[k] = v;
  restoreSingletons();
});

// ═══ A：take_screenshot 会话先验预告 ═══

test('R33-A1: 全空会话首张截图 ⇒ session_priors 计数三员 + 转向注（直接观察即地面真值）', async () => {
  const host = system as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(shotSystem())) host[k] = v;
  stubSingletons({ landmarks: 0, crystals: 0, wired: false });
  const out = await shotJson(freshSession());
  assert.equal(out.status, 'SUCCESS');
  const p = out.state_anchor.session_priors;
  assert.ok(p, 'session_priors 在场（会话首张）');
  assert.equal(p.ui_memory_landmarks, 0);
  assert.equal(p.swarm_crystals, 0);
  assert.equal(p.swarm_federation_wired, false);
  assert.match(p.note, /recall_ui and swarm_report would return empty/,
    '转向注点名两件空手工具（状态事实预告，非任务知识）');
  assert.match(p.note, /take_screenshot|zoom_inspect/, '转向注给地面真值通道');
});

test('R33-A2: 一次性律 —— 同会话第二张零字节；新会话重新披露', async () => {
  const host = system as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(shotSystem())) host[k] = v;
  stubSingletons({ landmarks: 0, crystals: 0, wired: false });
  const s1 = freshSession();
  const first = await shotJson(s1);
  const second = await shotJson(s1);
  assert.ok(first.state_anchor.session_priors, '首张披露');
  assert.equal('session_priors' in second.state_anchor, false, '第二张零字节（先验态会话内基本不变）');
  const third = await shotJson(freshSession());
  assert.ok(third.state_anchor.session_priors, '新会话键 ⇒ 重新披露（per-session 律）');
});

test('R33-A3: 非空状态 ⇒ 计数在场、转向注缺席（有先验时工具是真先验源，不误导）', async () => {
  const host = system as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(shotSystem())) host[k] = v;
  stubSingletons({ landmarks: 3, crystals: 5, wired: true });
  const out = await shotJson(freshSession());
  const p = out.state_anchor.session_priors;
  assert.ok(p, '预告在场（状态事实照报）');
  assert.equal(p.ui_memory_landmarks, 3);
  assert.equal(p.swarm_crystals, 5);
  assert.equal(p.swarm_federation_wired, true);
  assert.equal('note' in p, false, '非空 ⇒ 无转向注（recall_ui/swarm_report 此时是真先验源）');
});

test('R33-A4: 单例故障 ⇒ 键缺席且不消费（fail-open + 下帧重试律）', async () => {
  const host = system as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(shotSystem())) host[k] = v;
  const s = freshSession();
  stubSingletons({ swarmThrows: true });
  const broken = await shotJson(s);
  assert.equal('session_priors' in broken.state_anchor, false, '故障 ⇒ 键缺席（零回归）');
  // 恢复单例后同会话下一张 ⇒ 披露（失败未消费 —— 与「一次失败永久静默」区别）
  stubSingletons({ landmarks: 0, crystals: 0, wired: false });
  const healed = await shotJson(s);
  assert.ok(healed.state_anchor.session_priors, '失败不消费 ⇒ 通道恢复后下帧补披露');
});

// ═══ B：swarm_report 空手反重复 ═══

test('R33-B1: crystals=0 ⇒ next_step 硬化反重复（勿再调；路由只随成功行动结晶）', async () => {
  stubSingletons({ crystals: 0, wired: false });
  const out = JSON.parse(await execOf(createSwarmReportTool())({}));
  assert.equal(out.status, 'SUCCESS');
  assert.match(out.next_step, /do not re-call|Do NOT re-call/i,
    '反重复转向在册（旧文案「会自动结晶」诱导等待/重探）');
  assert.match(out.next_step, /crystallize|your own successful/i, '结晶条件如实（只随行动积累）');
});

test('R33-B2: crystals>0 ⇒ 原文案保持（高成功路由优先，零反重复注入）', async () => {
  stubSingletons({ crystals: 3, wired: true });
  const out = JSON.parse(await execOf(createSwarmReportTool())({}));
  assert.match(out.next_step, /Prefer high-success routes/, '非空 ⇒ 原转向逐字保持');
  assert.doesNotMatch(out.next_step, /re-call/i, '非空 ⇒ 零反重复注入');
});

// ═══ C：recall_ui 空手转向硬化 ═══

test('R33-C1: 零命中 ⇒ next_step 含「存入前恒空」反重复律（精确短语，非既有「will save」弱命中）', async () => {
  (uiMemory as unknown as Record<string, unknown>).recall = () => [];
  try {
    const out = JSON.parse(await execOf(createRecallUiTool())({ query: '保存按钮' }));
    assert.equal(out.status, 'SUCCESS');
    assert.match(String(out.next_step), /take_screenshot|zoom_inspect/, '视觉通道转向保持');
    assert.match(String(out.next_step), /stays empty until remember_ui/i,
      '反重复律在册（存入前恒空 —— 勿重复同查询）');
  } finally {
    delete (uiMemory as unknown as Record<string, unknown>).recall;
  }
});

// ═══ D：源级正则（接线说明书在册）═══

test('R33-D: 预告接线 + 一次性 Set + 两描述指针 + 反重复话术在册', () => {
  const shotSrc = readFileSync(new URL('../src/tools/takeScreenshot.ts', import.meta.url), 'utf8');
  assert.match(shotSrc, /session_priors/, '预告键接线');
  assert.match(shotSrc, /sessionPriorsDisclosed/, '一次性 Set 在册（per-session 消费律）');
  assert.match(shotSrc, /uiMemory/, '地标计数源接线');
  assert.match(shotSrc, /swarm\.report/, '结晶计数源接线');

  const cogSrc = readFileSync(new URL('../src/tools/cognitions.ts', import.meta.url), 'utf8');
  assert.match(cogSrc, /session_priors/, 'swarm_report 描述指针（首调预防常驻面）');
  assert.match(cogSrc, /re-call/i, '反重复话术在册');

  const memSrc = readFileSync(new URL('../src/tools/uiMemoryTools.ts', import.meta.url), 'utf8');
  assert.match(memSrc, /session_priors/, 'recall_ui 描述指针');
  assert.match(memSrc, /stays empty|remember_ui/, '反重复律话术在册');
});
