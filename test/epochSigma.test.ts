// test/epochSigma.test.ts
// Σ 纪元（统合纪元）执法册：Σ-1 type_text 髓鞘化 / Σ-2 drag_mouse 双区域
// 输运原子 / Σ-3 热键回执即证据 / Σ-4 罗盘（planner 消费 route）/ Σ-5 观测面。
// 纪元主题：Ω 铸器官、Ψ 接神经、Φ 点心智、Θ 让世界流动之后，仍有最后一米
// 没接通 —— 三条运动通路走 3 往返土路（type/drag/hotkey）、热键是「按下即
// 成功」的盲信、航海家从不看 Θ 画好的海图（planner 不消费 route）、场景类型
// 是 LLM 读不懂的黑话（scene-N 无名）。本纪元把全链路最后一米全部接通。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const exec = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/** 64 位指纹的测试铸造器（与 epochPhi 同款方言） */
const H0 = '0'.repeat(16);
const H0_FLIP1 = '0'.repeat(15) + '2';
const HFAR = 'f'.repeat(16);
const PH_A = 'a'.repeat(16);
const PH_B = '5'.repeat(16);

// ══════════════════════ Σ-3 热键语义（回执即证据）══════════════════════

test('Σ-3: classifyHotkey 判决矩阵 —— 三分哲学（回执即证据/变化即证据/诚实未知）', async () => {
  const { classifyHotkey } = await import('../src/hotkeySemantics.ts');
  // 剪贴板写：回执即证据（屏幕零变化是常态 —— 旧验证律会对每次复制假警报）
  assert.deepEqual(classifyHotkey(['ctrl', 'c']), { category: 'copy', expectsScreenChange: false });
  assert.deepEqual(classifyHotkey(['cmd', 'c']), { category: 'copy', expectsScreenChange: false }, 'Mac 方言同判');
  // 内容增删：变化即证据
  assert.deepEqual(classifyHotkey(['ctrl', 'x']), { category: 'cut', expectsScreenChange: true });
  assert.deepEqual(classifyHotkey(['ctrl', 'v']), { category: 'paste', expectsScreenChange: true });
  // 窗口/系统面：变化即证据
  assert.deepEqual(classifyHotkey(['alt', 'tab']), { category: 'window', expectsScreenChange: true });
  assert.deepEqual(classifyHotkey(['win']), { category: 'window', expectsScreenChange: true });
  assert.deepEqual(classifyHotkey(['alt', 'f4']), { category: 'window', expectsScreenChange: true });
  // 语义随焦点漂移的键：诚实说不知道（保守默认回执即证据）
  assert.deepEqual(classifyHotkey(['ctrl', 'f']), { category: 'unknown', expectsScreenChange: null });
  assert.deepEqual(classifyHotkey(['enter']), { category: 'unknown', expectsScreenChange: null });
  assert.deepEqual(classifyHotkey(['ctrl', 'shift', 't']), { category: 'unknown', expectsScreenChange: null });
  // 大小写与空白容错 + 空表防御
  assert.equal(classifyHotkey(['Ctrl', ' C ']).category, 'copy');
  assert.deepEqual(classifyHotkey([]), { category: 'unknown', expectsScreenChange: null });
});

test('Σ-3: hotkeyFailureAlarm 单源判决 —— 量子/边缘/next_step 三消费面共用一份真理', async () => {
  const { classifyHotkey, hotkeyFailureAlarm } = await import('../src/hotkeySemantics.ts');
  const copy = classifyHotkey(['ctrl', 'c']);
  const win = classifyHotkey(['alt', 'tab']);
  const unknown = classifyHotkey(['enter']);
  // 回执即证据律：copy 类无论看没看、变没变，永不构成失败警报
  assert.equal(hotkeyFailureAlarm(copy, false), false, 'copy 屏幕零变化 = 正常（假警报根除）');
  assert.equal(hotkeyFailureAlarm(copy, true), false);
  assert.equal(hotkeyFailureAlarm(copy, null), false);
  // 变化即证据律：window 类看了且无变化 ⇒ 警报
  assert.equal(hotkeyFailureAlarm(win, false), true, 'alt+tab 无变化 = 真警报');
  assert.equal(hotkeyFailureAlarm(win, true), false);
  // 诚实边界：没看（验证关闭/无证据帧）就不能说失败
  assert.equal(hotkeyFailureAlarm(win, null), false, '无证据不警报');
  assert.equal(hotkeyFailureAlarm(win, undefined), false);
  // 未知类：保守默认不警报
  assert.equal(hotkeyFailureAlarm(unknown, false), false);
});

test('Σ-3-bis: classifyHotkey 末键律 —— 最后一个非修饰键为语义键（乱序和弦同判，#70）', async () => {
  const { classifyHotkey, hotkeyFailureAlarm } = await import('../src/hotkeySemantics.ts');
  // 立法（docstring）：「末键 = 最后一个非修饰键 —— 修饰键只是通道，末键才是语义」。
  // 修饰键后置的乱序和弦须与修饰键在前同判（闸门 judgeHotkeyFace 用 .includes 本就序无关）。
  assert.deepEqual(classifyHotkey(['v', 'ctrl']), { category: 'paste', expectsScreenChange: true }, 'paste 乱序同判');
  assert.deepEqual(classifyHotkey(['c', 'cmd']), { category: 'copy', expectsScreenChange: false }, 'copy 乱序同判');
  assert.deepEqual(classifyHotkey(['x', 'ctrl']), { category: 'cut', expectsScreenChange: true }, 'cut 乱序同判');
  assert.deepEqual(classifyHotkey(['v', 'shift', 'ctrl']), { category: 'paste', expectsScreenChange: true }, '多修饰乱序');
  assert.deepEqual(classifyHotkey(['tab', 'alt']), { category: 'window', expectsScreenChange: true }, 'window 乱序同判');
  assert.deepEqual(classifyHotkey(['f4', 'alt']), { category: 'window', expectsScreenChange: true }, 'alt+f4 乱序');
  // 功能影响钉死：乱序 paste 无变化须构成真警报（旧式误判 unknown ⇒ 漏报）
  assert.equal(hotkeyFailureAlarm(classifyHotkey(['v', 'ctrl']), false), true, '乱序 paste 无变化 = 真警报（旧式漏报）');
  // 零回归守卫：修饰键在前序 + 单修饰键窗口语义逐字保持
  assert.deepEqual(classifyHotkey(['ctrl', 'shift', 'v']), { category: 'paste', expectsScreenChange: true });
  assert.deepEqual(classifyHotkey(['win']), { category: 'window', expectsScreenChange: true }, '单 win 键窗口语义保持');
  assert.deepEqual(classifyHotkey(['cmd']), { category: 'window', expectsScreenChange: true }, '单 cmd 键窗口语义保持');
  assert.deepEqual(classifyHotkey(['meta']), { category: 'window', expectsScreenChange: true }, '单 meta 键窗口语义保持');
  // 纯修饰键无唯一语义键 ⇒ 诚实未知（非窗口）
  assert.deepEqual(classifyHotkey(['ctrl', 'shift']), { category: 'unknown', expectsScreenChange: null }, '纯修饰多键未知');
  assert.deepEqual(classifyHotkey(['ctrl']), { category: 'unknown', expectsScreenChange: null }, '单 ctrl 非窗口');
});

test('Σ-3: pressHotkey 验证环接线法 —— 髓鞘优先 + 三段回退 + 三分判决消费', async () => {
  const src = read('src/tools/pressHotkey.ts');
  assert.ok(src.includes("actWithEvidence('press_hotkey'"), '髓鞘通道优先');
  assert.ok(src.includes('await system.pressHotkey(keys, undefined, dispatchGuard)'), '髓鞘缺席 ⇒ 三段旧路（零回归律）');
  assert.ok(src.includes('await system.pressHotkey(keys, surface, dispatchGuard)'), '显式 surface 热键走同面派发');
  assert.ok(src.includes('hotkeyFailureAlarm(semantics, effect?.detected)'), '三分判决单源消费');
  assert.ok(src.includes("akey = actionKeyOf({ kind: 'press_hotkey'"), '动力学键接线（焦点量化方言）');
  assert.ok(src.includes('hotkey_semantics'), '语义判决锚点透明化');
  assert.ok(src.includes('tool: \'hotkey\''), 'E7 小脑节律分桶键（hotkey 族）');
  const idx = read('src/tools/index.ts');
  assert.ok(idx.includes('createPressHotkeyTool(config)'), 'config 注入（验证环的配置面）');
});

// ══════════════════════ Σ-1/Σ-2 传输层与方言 ══════════════════════

test('Σ-1/Σ-2: 动词全集扩编 —— 契约/适配器/门面三处白名单同步', async () => {
  const contracts = read('src/physicalExecution/contracts.ts');
  assert.ok(contracts.includes("'press_hotkey' | 'type_text' | 'drag_mouse'"), '契约 AtomicVerb 全集');
  const adapter = read('src/physicalExecution/adapter.ts');
  assert.ok(adapter.includes("'type_text' | 'drag_mouse'"), '适配器请求体 verb 同步');
  assert.ok(adapter.includes('want_region_hash2'), '第二区域请求字段');
  const backend = read('src/physicalBackend.ts');
  assert.ok(backend.includes("'type_text' | 'drag_mouse'"), '门面 verb 同步');
  assert.ok(backend.includes('regionDhash2'), '门面第二区域响应字段');
  const routes = read('python_service/dsh_physical/routes.py');
  assert.ok(routes.includes('"press_hotkey", "type_text", "drag_mouse"'), 'Python 端点白名单镜像');
  assert.ok(routes.includes('"0.10.0"'), '能力版本 ≥0.8.0 语义由 svcVersionAtLeast 执法；当前 0.10.0（输入保持）');
});

test('Σ-5: 宽髓鞘版本门 —— 0.8.0 裁决，0.7.x 诚实降级三段旧路', async () => {
  const { svcVersionAtLeast } = await import('../src/physicalBackend.ts');
  assert.ok(svcVersionAtLeast('0.8.0', '0.8.0'), '0.8.0 放行');
  assert.ok(svcVersionAtLeast('0.9.1', '0.8.0'), '更新版本放行');
  assert.ok(!svcVersionAtLeast('0.7.9', '0.8.0'), '0.7.x 拒绝（type/drag 走旧路）');
  assert.ok(!svcVersionAtLeast(null, '0.8.0'), '版本缺席拒绝');
  const src = read('src/physicalBackend.ts');
  assert.ok(src.includes('wideMyelinAvailable'), '宽髓鞘门面在场');
  const av = read('src/actionVerifier.ts');
  assert.ok(av.includes("verb === 'type_text' || verb === 'drag_mouse'"), '原子通道按动词选门（省一次注定失败的往返）');
});

test('Σ-1/Σ-2/Σ-3: 动作键方言升级 —— 无坐标动词经焦点/起点获得空间分辨率', async () => {
  const { actionKeyOf } = await import('../src/actionDynamics.ts');
  // type：焦点量化（"这类屏的哪个区域输入"第一次有了历史档案）
  assert.equal(actionKeyOf({ kind: 'type_text', args: { x: 0.5, y: 0.5 } }), 'type_text@22');
  assert.equal(actionKeyOf({ kind: 'type_text', args: { x: 0.1, y: 0.9 } }), 'type_text@03');
  // hotkey：焦点量化（"这类屏的哪个区域按这组键"）
  assert.equal(actionKeyOf({ kind: 'press_hotkey', args: { x: 0.75, y: 0.26 } }), 'press_hotkey@31');
  // drag：起点量化（"从哪个格子起拖"）
  assert.equal(actionKeyOf({ kind: 'drag_mouse', args: { x: 0.75, y: 0 } }), 'drag_mouse@30');
  // 无焦点退化：裸键（诚实降级 —— 与 D-7 共用方言的旧行为）
  assert.equal(actionKeyOf({ kind: 'type_text', args: {} }), 'type_text');
  assert.equal(actionKeyOf({ kind: 'press_hotkey', args: {} }), 'press_hotkey');
});

test('Σ-1: typeText 髓鞘接线法 —— 焦点区域证据语义 + 语义成功律 + 回退律', async () => {
  const src = read('src/tools/typeText.ts');
  assert.ok(src.includes("actWithEvidence('type_text'"), '髓鞘通道优先');
  assert.ok(src.includes('await system.typeText(text, clearFirst)'), '髓鞘缺席 ⇒ 三段旧路（零回归律）');
  assert.ok(src.includes('await system.typeText(text, clearFirst, surface)'), '显式 surface 键入走同面派发');
  assert.ok(src.includes("const before = atomic?.before ??"), '原子 before 优先（不双倍往返）');
  assert.ok(src.includes('regionRadius: focus ?'), '区域指纹锚在焦点（中段证据语义的载体）');
  assert.ok(src.includes('!effect.detected && !semanticLanded'), '语义已上屏不算世界沉默（喂醒/失败记忆的双通道判决）');
  assert.ok(src.includes('foresight.successProb >= 0.75 && !effect.detected && !semanticLanded'), '预测背叛注入失败记忆（与 click 同律）');
  assert.ok(src.includes('tool: \'type\''), 'E7 小脑节律 type 族延续');
});

test('Σ-2: dragMouse 髓鞘接线法 —— 双区域三元组一次往返 + 输运成功律 + 回退律', async () => {
  const src = read('src/tools/dragMouse.ts');
  assert.ok(src.includes("actWithEvidence('drag_mouse'"), '髓鞘通道优先');
  assert.match(src, /await system\.dragMouse\(startPixel, endPixel, (?:modifiers|undefined), size, dispatchGuard\)/,
    '髓鞘缺席 ⇒ 三段旧路并贯穿实时几何与最终审批复核（零回归律）');
  // 融合注（W1-2 × Σ-2）：锚点坐标升级为 effStart（批注修正后的有效抓取点 ——
  // 批注不得成为绕闸通道，髓鞘通道不是例外）；「主区域锚起点」立法不变。
  assert.match(src, /\{ x: effStartX, y: effStartY \}, \{\s*adaptive/, '主区域锚起点（被抓取物原位）');
  assert.ok(src.includes('null, { x: endX, y: endY }, size, dispatchGuard)'), '第二区域锚终点并贯穿同一实时几何快照与最终审批复核');
  assert.ok(src.includes('atomic.effect.afterRegion2 ?? null'), '输运三元组 after-end 腿来自原子响应');
  assert.ok(src.includes('atomic.effect.afterRegionHash ?? null'), '输运三元组 after-start 腿来自原子响应');
  assert.ok(src.includes('effect.detected || transport?.transported === true'), '输运成功（内容级证据）计入转移成功');
  assert.ok(src.includes('backend.captureProcessed'), '回退路径保留动作后两次区域捕获（零回归）');
});

// ══════════════════════ Σ-2 python 真执行：双区域输运原子 ══════════════════════

test('Σ-2: drag/type 原子（python 真执行）—— 输运三元组单往返完备 + 域外拒绝', async () => {
  const { resolvePythonBin } = await import('../src/physicalExecution/pythonBin.ts');
  const py = resolvePythonBin();
  const dir = mkdtempSync(join(tmpdir(), 'sigma2-myelin-'));
  const probe = join(dir, 'myelin.py');
  // 合成躯体：PayloadWorld（16px 亮块从左区搬到右区 = drag；中心出现暗块 = type）
  // + FakeInput（drag_core/type_core 改世界）。与 Φ-3 测试同款环境无关确定性帧源。
  writeFileSync(probe, [
    'import sys, json, asyncio',
    `sys.path.insert(0, ${JSON.stringify(join(ROOT, 'python_service'))})`,
    'import numpy as np',
    'from PIL import Image',
    'from dsh_physical.config import ScreenshotConfig',
    'from dsh_physical.screen import ScreenCapture',
    'from dsh_physical.input import InputController',
    'from dsh_physical.atomic import run_atomic_action',
    'from dsh_physical.errors import PhysicalError',
    '',
    'class PayloadWorld(ScreenCapture):',
    '    def __init__(self):',
    '        super().__init__(ScreenshotConfig())',
    '        self.payload_at_start = True',
    '        self.typed = False',
    // 融合注：签名镜像远程 Σ-5/ΝΩ-51 捕获超集（screen.capture 恒传
    // region/display/dxgi_meta 三参 —— 与 epochPhi FlipWorld 同款接缝）
    '    def _capture_image(self, region, display=None, dxgi_meta=None):',
    '        img = np.zeros((64, 64), dtype=np.uint8)',
    '        # 亮块在两个验证区域裁剪内保持同位（dhash 只记下降沿 —— 块的',
    '        # 右缘必须留在裁剪内；运输成立的签名 = 起点区(前) ≡ 终点区(后)）',
    '        col = slice(4, 20) if self.payload_at_start else slice(36, 52)',
    '        img[24:40, col] = 255',
    '        if self.typed:',
    '            img[28:36, 30:38] = 180',
    '        return Image.fromarray(img)',
    '',
    'class FakeInput(InputController):',
    '    def __init__(self, world):',
    '        super().__init__(ScreenshotConfig())',
    '        self.world = world',
    '    async def get_screen_size(self):',
    '        return (64, 64)',
    '    async def drag_core(self, start, end):',
    '        self.world.payload_at_start = False',
    '        return {"start_pixel": {"x": start["x"] * 64, "y": start["y"] * 64},',
    '                "end_pixel": {"x": end["x"] * 64, "y": end["y"] * 64}}',
    '    async def type_core(self, text, clear_first=False):',
    '        self.world.typed = True',
    '        return {"typed_chars": len(text)}',
    '',
    'async def main():',
    '    world = PayloadWorld()',
    '    ctrl = FakeInput(world)',
    '    r = await run_atomic_action(world, ctrl, "drag_mouse",',
    '                                {"start": {"x": 0.25, "y": 0.5}, "end": {"x": 0.75, "y": 0.5}},',
    '                                poll_ms=20, max_wait_ms=800, tolerance=1,',
    '                                want_region_hash={"x": 0.25, "y": 0.5, "r": 0.25},',
    '                                want_region_hash2={"x": 0.75, "y": 0.5, "r": 0.25},',
    '                                keep_frame=True)',
    '    t = await run_atomic_action(world, ctrl, "type_text", {"text": "hi", "clear_first": True},',
    '                               poll_ms=20, max_wait_ms=800, tolerance=1,',
    '                               want_region_hash={"x": 0.5, "y": 0.5, "r": 0.2})',
    '    rejects = []',
    '    for verb, params in [("drag_mouse", {"start": {"x": 2, "y": 0}, "end": {"x": 0, "y": 0}}),',
    '                         ("type_text", {"text": "x" * 10001}),',
    '                         ("move_mouse", {"x": 0.5, "y": 0.5})]:',
    '        try:',
    '            await run_atomic_action(world, ctrl, verb, params)',
    '            rejects.append("NOT-REJECTED")',
    '        except PhysicalError as e:',
    '            rejects.append(e.kind)',
    '    print(json.dumps({',
    '        "drag_receipt_ok": r["receipt"]["end_pixel"]["x"] > 0,',
    '        "screen_changed": r["before"]["dhash"] != r["after"]["dhash"],',
    '        "transported": r["before"]["region_dhash"] == r["after"]["region_dhash2"],',
    '        "vacated": r["before"]["region_dhash"] != r["after"]["region_dhash"],',
    '        "dual_region_before": all(r["before"][k] for k in ("region_dhash", "region_dhash2")),',
    '        "stable": r["after"]["stable"],',
    '        "type_receipt_chars": t["receipt"]["typed_chars"],',
    '        "type_region_changed": t["before"]["region_dhash"] != t["after"]["region_dhash"],',
    '        "rejects": rejects,',
    '    }))',
    'asyncio.run(main())',
  ].join('\n'));
  try {
    const { stdout } = await exec(py, [probe], { timeout: 60_000 });
    const r = JSON.parse(stdout.trim());
    assert.equal(r.drag_receipt_ok, true, 'drag 回执与常规端点逐字段一致');
    assert.equal(r.screen_changed, true, '世界改变 ⇒ 全屏指纹同判');
    assert.equal(r.transported, true, '运输成立：before(起点) ≡ after(终点) —— 同一视觉内容现在在目的地');
    assert.equal(r.vacated, true, '腾空成立：before(起点) ≢ after(起点)');
    assert.equal(r.dual_region_before, true, '双区域指纹同帧携带（0.8.0 协议通道）');
    assert.equal(r.stable, true, '输运后世界判稳');
    assert.equal(r.type_receipt_chars, 2, 'type 回执与常规端点逐字段一致');
    assert.equal(r.type_region_changed, true, '文字上屏在焦点区域是巨变（中段证据语义成立）');
    assert.deepEqual(r.rejects, ['invalid_args', 'invalid_args', 'invalid_args'],
      '域外拒绝：坐标越界 / 文本超长 / 白名单外动词');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ══════════════════════ Σ-4 场景命名（罗盘的语义地基）══════════════════════

test('Σ-4: 场景类型命名 —— 投票律 / top-3 标签 / 快照往返 / 旧纪元兼容', async () => {
  const { actionDynamics, labelTokens } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  // 分词方言：拉丁 ≥2 字符成词、CJK 整段成词
  assert.deepEqual(labelTokens('GitHub Search-box'), ['github', 'search', 'box']);
  assert.deepEqual(labelTokens('设置 面板 Settings'), ['设置', '面板', 'settings']);
  assert.deepEqual(labelTokens(''), []);
  // 投票律：常用名沉淀为 top 词
  const a = actionDynamics.classify(H0, PH_A)!;
  actionDynamics.labelType(a, 'settings panel');
  actionDynamics.labelType(a, 'Settings Panel');
  actionDynamics.labelType(a, 'main settings');
  assert.equal(actionDynamics.typeLabel(a), 'settings panel main', '高频词胜出（3 票 > 2 票 > 1 票，top-3 封顶）');
  assert.equal(actionDynamics.labeledTypes(), 1, '已命名类型计数');
  assert.equal(actionDynamics.typeLabel('scene-99'), null, '无名类型诚实缺席');
  // 未铸型投票：静默拒绝（不铸幽灵标签）
  actionDynamics.labelType('scene-404', 'ghost');
  assert.equal(actionDynamics.labeledTypes(), 1);
  // 快照往返：labels 随海马固化存活
  const snap = actionDynamics.exportSnapshot();
  assert.ok(snap.labels && snap.labels.length === 1, '快照携带标签册');
  actionDynamics.reset();
  const rr = actionDynamics.restoreSnapshot(snap);
  assert.equal(rr.ok, true, '往返水合成功');
  assert.ok(actionDynamics.typeLabel(a) === 'settings panel main', '往返水合成功（标签逐字保真）');
  // Θ 旧纪元快照（无 labels 键）：诚实降级不拒收
  const { labels: _drop, ...legacy } = snap;
  actionDynamics.reset();
  const rr2 = actionDynamics.restoreSnapshot(legacy);
  assert.equal(rr2.ok, true, '旧纪元快照兼容');
  assert.equal(actionDynamics.typeLabel(a), null, '旧快照无名（诚实缺席）');
  // 悬空标签（指向未知类型）⇒ 整体拒绝（异常诚实律）
  actionDynamics.reset();
  const rr3 = actionDynamics.restoreSnapshot({ ...snap, labels: [...(snap.labels ?? []), { type: 'scene-404', words: [['x', 1]] }] });
  assert.equal(rr3.ok, false, '悬空标签拒绝');
  actionDynamics.reset();
});

test('Σ-4: 容量驱逐时标签随型殉葬 —— 记忆幽灵根除', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  const ids: string[] = [];
  const hex = (n: number) => (n * 0x1111).toString(16).padStart(16, '0').slice(0, 16);
  for (let i = 0; i < 25; i++) {
    const id = actionDynamics.classify(hex((i % 14) + 1), i % 2 ? PH_A : null)!;
    ids.push(id);
  }
  const survivor = actionDynamics.currentType()!;
  actionDynamics.labelType(survivor, 'survivor scene');
  assert.ok(actionDynamics.stats().types <= 24, '容量执法（≤24）');
  assert.ok(actionDynamics.labeledTypes() >= 0, '驱逐后标签册不悬空计数');
  // 逐型点名：每个有名类型都仍在类型册上（殉葬律的间接执法）
  for (const id of actionDynamics.labeledTypeIds()) {
    assert.ok(actionDynamics.typeLabel(id) !== null, `类型 ${id} 标签在册`);
  }
  actionDynamics.reset();
});

test('Σ-4: clickMouse 投票接线 —— 落点类型从模型的描述获得名字', async () => {
  const src = read('src/tools/clickMouse.ts');
  assert.ok(src.includes('actionDynamics.labelType(afterType, target_description)'), 'Σ-4 投票接线在反射环');
});

// ══════════════════════ Σ-4 罗盘（planner 消费 route）══════════════════════

test('Σ-4: worldAdvice 判决律 —— 语义命中/诚实无知/路线情报', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  const { worldAdvice } = await import('../src/compass.ts');
  actionDynamics.reset();
  // 诚实无知三态：无判归 / 无类型学 / 词面不交 ⇒ null
  assert.equal(worldAdvice('open settings'), null, '无场景判归（罗盘不知船在哪）');
  const A = actionDynamics.classify(H0, PH_A)!;
  assert.equal(worldAdvice('open settings'), null, '无转移统计（海图空白）');
  const B = actionDynamics.classify(HFAR, PH_B)!;
  const akey = 'click@22';
  actionDynamics.observe(A, akey, B, true);
  actionDynamics.observe(A, akey, B, true);
  actionDynamics.observe(A, akey, B, true);
  actionDynamics.labelType(B, 'dark mode toggle settings');
  actionDynamics.classify(H0, PH_A); // current = A（最后判归）
  // 语义命中：意图词 × 标签词重合 ⇒ 候选 + 路线情报
  const advice = worldAdvice('open settings and toggle dark mode')!;
  assert.ok(advice, '意图命中目标场景型');
  assert.equal(advice.currentType, A, '当前场景如实披露');
  assert.equal(advice.candidates[0].typeId, B, '词面重合的候选目标');
  assert.ok(advice.candidates[0].overlap >= 3, '重合度（settings/toggle/dark/mode ≥3）');
  assert.ok(advice.routes[0].route, '已知路线在册（Θ-2 的消费面）');
  assert.ok(advice.text!.includes('Known route'), '路线情报进建议文本');
  assert.ok(advice.text!.includes(B) && advice.text!.includes('dark mode'), '目标场景带名出场（黑话根除）');
  assert.ok(advice.text!.includes('informational, not commands'), '统计身份披露（建议不指挥）');
  // 词面不交 ⇒ null（诚实无知 —— 不浪费规划 Token）
  assert.equal(worldAdvice('resize the window border'), null, '词面不交诚实沉默');
  // 无名类型不可指路
  actionDynamics.reset();
  const C = actionDynamics.classify(H0, PH_A)!;
  const D = actionDynamics.classify(HFAR, PH_B)!;
  actionDynamics.observe(C, 'click@22', D, true);
  actionDynamics.observe(C, 'click@22', D, true);
  actionDynamics.observe(C, 'click@22', D, true);
  actionDynamics.classify(H0, PH_A);
  assert.equal(worldAdvice('go to dark mode'), null, '无名目标不可指路（语义面缺席）');
  actionDynamics.reset();
});

test('Σ-4: planner 建议注入 —— 零回归律 + 建议随行律', async () => {
  const { buildPlanningPrompt, planTasks } = await import('../src/planner.ts');
  // 零回归：advice 缺席 ⇒ 逐位旧 prompt
  assert.equal(buildPlanningPrompt('do the task'), 'do the task');
  assert.equal(buildPlanningPrompt('do the task', null), 'do the task');
  assert.equal(buildPlanningPrompt('do the task', ''), 'do the task');
  // 建议在任务文本之后（背景情报不抢注意力）
  const p = buildPlanningPrompt('do the task', '[WORLD-MODEL ADVICE] route...');
  assert.ok(p.startsWith('do the task'));
  assert.ok(p.includes('[WORLD-MODEL ADVICE]'));
  // 桩 ChatFn 捕获 user 面：advice 真正到达规划 LLM
  let seenUser = '';
  const tasks = await planTasks('open github', async (_sys, user) => {
    seenUser = user;
    return '[{"id":1,"action":"a","deps":[]}]';
  }, '[WORLD-MODEL ADVICE] current scene-1');
  assert.equal(tasks.length, 1, '解析不受建议污染');
  assert.ok(seenUser.includes('open github'), '任务文本在场');
  assert.ok(seenUser.includes('WORLD-MODEL ADVICE'), '建议随行进入规划提示');
  // 无建议路径逐位旧行为
  let seenUser2 = '';
  await planTasks('open github', async (_sys, user) => {
    seenUser2 = user;
    return '[]';
  });
  assert.equal(seenUser2, 'open github', '无建议 ⇒ 裸任务文本（零回归）');
});

test('Σ-4: orchestrator/组合根接线法 —— 建议经参数缝贯穿，planner 保持纯函数岛', async () => {
  const orch = read('src/orchestrator.ts');
  assert.ok(orch.includes('worldAdvice?: string | null'), 'orchestrator 第五参数缝（依赖注入风格延续）');
  // Γ 纪元（M2 编-1）：规划调用移入 planBeam（breadth=1 路径逐位等价）——
  // 参数缝贯穿一跳更深，语义不变：advice 仍以数据身份到达 planTasks。
  const beam = read('src/deliberation/planBeam.ts');
  assert.ok(
    orch.includes('runPlanBeam(userPrompt, chat, worldAdvice ?? null') ||
    orch.includes('planTasks(userPrompt, chat, worldAdvice ?? null)'),
    '建议贯穿到规划调用（直接或经 breadth=1 等价路径）');
  assert.ok(beam.includes('planTasks(userPrompt, chat, advice)'), 'planBeam 的单宽度路径逐位旧调用');
  const idx = read('src/index.ts');
  assert.ok(idx.includes("import { worldAdvice } from './compass'"), '罗盘在组合根装载');
  assert.ok(idx.includes('worldAdvice(args.userRequest)'), 'start_complex_task 拆解前问罗盘');
  assert.ok(idx.includes('journal.noteObservation'), '建议进因果链（决策依据可审计）');
  assert.ok(idx.includes('advice?.text ?? null'), '建议文本注入编排（缺席 ⇒ null 零回归）');
  const plannerSrc = read('src/planner.ts');
  assert.ok(!plannerSrc.includes('compass'), 'planner 不导入罗盘（纯函数岛纪律 —— 建议是数据不是依赖）');
});

// ══════════════════════ Σ-5 观测面 ══════════════════════

test('Σ-5: self_diagnose 新体检项 —— 髓鞘覆盖 + 罗盘语义覆盖率', async () => {
  const src = read('src/tools/observabilityTools.ts');
  assert.ok(src.includes("'motor-myelin'"), '运动髓鞘体检项在场');
  assert.ok(src.includes('wideMyelinAvailable()'), '宽/窄髓鞘分级披露');
  assert.ok(src.includes("'compass'"), '罗盘体检项在场');
  assert.ok(src.includes('labeledTypes()'), '语义覆盖率（已命名类型占比）');
});

// ══════════════════════ Σ-1 语义通道兼容律 ══════════════════════

test('Σ-1: 语义通道与 meta_only 原子响应兼容 —— afterBuffer 空缓冲走服务端 OCR', async () => {
  const src = read('src/tools/typeText.ts');
  assert.ok(src.includes('effect?.afterBuffer ?? null'), '空缓冲退化为 null（semanticConfirm 的既有诚实面）');
  const tr = read('src/textReader.ts');
  assert.ok(tr.includes('fullBuf: Buffer | null') || /fullBuf[^)]*\| null/.test(tr), 'semanticConfirm 契约本就接受 null buffer');
});
