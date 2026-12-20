// test/dg57.numericHotkeys.test.ts
// D-G57（ἈΓΩΝ·D-ΑΓ-17，R2-2 余量）：热键白名单数字键 0-9 收口 —— 与字母同律。
//   根因（R2-2 字母修复的同源镜像滞后）：python _KEY_MAP 早已含 0-9
//   （input.py `**{str(d): str(d) for d in range(0, 10)}`），shaper Linux 臂已用
//   system.pressHotkey(['ctrl','0']) 做缩放归零 —— 但 TS 工具层白名单
//   HOTKEY_WHITELIST_KEYS 与 system._getKey fallbackMap 仍缺 0-9 ⇒ ctrl+0 /
//   ctrl+1..9（浏览器/IDE 标签导航）在**协议层**即被 ToolArgsError 拒，模型被迫
//   走菜单旁路（与 R1-8「缺 s ⇒ ctrl+s 被拒」同一根因家族）。
//   修法：三层镜像同步补 0-9（schema 枚举 / system fallbackMap / python Key Literal
//   声明面）；_KEY_MAP 运行时面早已支持，无需改。fallbackMap 补 `0:'0'` 是
//   **可证行为保持**：try 支 nj.Key[name]=nj.Key['0'] 与 nj.Key[fallbackMap['0']]
//   =nj.Key['0'] 同索引（第二查恒等于第一查）；catch 支 '0' ?? '0' ≡ undefined
//   ?? '0' ≡ '0'。唯一功能变化在工具 schema 层（不再协议层拒 ctrl+0）。
//   安全边界**不因数字扩员弱化**（fail-closed 同 R2-2③）：黑名单语义不动
//   （alt+f4/meta 族/ctrl+alt+delete/ctrl+shift+esc/alt+space 仍拒）；win/meta/super
//   仍排除于白名单 ⇒ win+1..9 任务栏发射和弦无法成形（OS 壳层域）。数字键无论与
//   ctrl/alt/shift 何组合都在应用表面 + 纯视觉闭环内（ctrl+0 缩放归零可重做 /
//   ctrl+1..9 标签切换可逆），与字母同律。
//   '+' 符号（shaper Linux 臂 ctrl+'+'）为离线不可验余量：nut-js Key 枚举须
//   PascalCase 成员名（system.ts:121-122），裸 '+' 回传是非法键；正确映射
//   （Add 小键盘 / Equal+shift 主键盘 / 布局相关）须真机确认 —— 本册不扩 '+'，
//   台账 D-G57 记部分闭环（数字 0-9 闭环，'+' 余量在案）。
// 全离线确定性：monkey-patch system.pressHotkey 捕获派发；focusTracker.clear；
//   零后端、零网络、零真实物理设备（nut-js 缺席不影响：派发面在 system 边界截断）。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import type { Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import { focusTracker } from '../src/focusTracker.ts';
import { hotkeyBlacklistHit, getHotkeyBlacklistCsv } from '../src/system.hotkeyPolicy.ts';
import { assertActionAllowed } from '../src/tools/actionGate.ts';
import { createPressHotkeyTool, HOTKEY_WHITELIST_KEYS } from '../src/tools/pressHotkey.ts';

type Executable = { execute: (a: unknown) => Promise<string> };
const exec = (t: unknown): ((a: unknown) => Promise<string>) => (t as Executable).execute;

// ─── 公共脚手架（r22 同法：fake system 捕获派发 + focusTracker 清账）───
const sysOriginal = system.pressHotkey.bind(system);
let dispatched: unknown[] = [];

function installFakeSystem(): void {
  dispatched = [];
  (system as { pressHotkey: unknown }).pressHotkey = async (keys: unknown) => { dispatched.push(keys); };
}

beforeEach(() => { focusTracker.clear(); installFakeSystem(); });
afterEach(() => { (system as { pressHotkey: unknown }).pressHotkey = sysOriginal; focusTracker.clear(); });

// 与 Config 缺省同值的黑名单 + ΠΑΝ-10 补全键（执法词表不因白名单扩员而变）
const hotkeyCfg = {
  enableApprovalGate: true,
  dangerPatterns: 'send,发送,delete,删除,pay,支付',
  enableRiskGate: true,
  riskPatterns: '',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  hotkeyBlacklist: getHotkeyBlacklistCsv(),
} as unknown as Config;

const DIGITS = '0123456789'.split('');

// ═══ ① 白名单含数字键 0-9（与字母同律——应用内安全面）═══

test('D-G57①: HOTKEY_WHITELIST_KEYS 含 0-9（ctrl+0 缩放归零 / ctrl+1..9 标签导航）', () => {
  const set = new Set(HOTKEY_WHITELIST_KEYS);
  for (const d of DIGITS) {
    assert.ok(set.has(d), `数字键 ${d} 必须在白名单（修复前：缺 ⇒ 协议层拒）`);
  }
});

// ═══ ② schema 枚举含 0-9 且仍排除 OS 壳层别名（安全边界不变）═══

test('D-G57②: press_hotkey schema 枚举含 0-9，OS 壳层别名仍排除，枚举=白名单', () => {
  const params = (createPressHotkeyTool() as unknown as { parameters: Record<string, any> }).parameters;
  const keys = params?.properties?.keys ?? params?.keys;
  const en: unknown[] = keys?.items?.enum ?? keys?.enum;
  assert.ok(Array.isArray(en), '枚举必须呈现');
  for (const d of DIGITS) assert.ok(en.includes(d), `数字 ${d} 必须进枚举（模型可见合法键集）`);
  // 安全边界不变：OS 壳层别名仍排除（第一道防线枚举排除，第二道黑名单）
  for (const k of ['win', 'meta', 'super', 'printscreen', 'insert', 'capslock']) {
    assert.ok(!en.includes(k), `OS 壳层键 ${k} 不得进枚举（数字扩员不弱化安全边界）`);
  }
  assert.deepEqual([...en].sort(), [...HOTKEY_WHITELIST_KEYS].sort(), '枚举 = 导出白名单键集');
});

// ═══ ③ 协议层仍拒 win 和弦（win+数字 OS 壳层发射和弦无法成形）═══

test('D-G57③: 协议层仍拒 ctrl+win / win+1 / win+0 / meta+5（win/meta 排除 ⇒ 任务栏发射和弦无法成形）', async () => {
  const tool = createPressHotkeyTool();
  for (const chord of [['ctrl', 'win'], ['win', '1'], ['win', '0'], ['meta', '5']]) {
    await assert.rejects(
      exec(tool)({ keys: chord }),
      (e: Error) => e.constructor.name.includes('ToolArgsError'),
      `${chord.join('+')} 必须协议层拒（win/meta 不在白名单）`,
    );
  }
  assert.equal(dispatched.length, 0, 'OS 壳层和弦零物理派发');
});

// ═══ ④ 三层镜像同步（system fallbackMap / python Key Literal / _KEY_MAP range）═══

test('D-G57④: 三层镜像——system fallbackMap 含 0-9 / python Key Literal 含 "0"-"9" / _KEY_MAP range(0,10)', () => {
  const sys = readFileSync(new URL('../src/system.ts', import.meta.url), 'utf8');
  const fm = sys.match(/const fallbackMap[^{]*\{([\s\S]*?)\}/);
  assert.ok(fm, 'system.ts fallbackMap 块可定位');
  // 键后随引号值（fallbackMap 值全为字符串字面）—— 与 no31② 同正则，数字可提
  const sysKeys = [...fm[1].matchAll(/([a-z0-9]+)(?=\s*:\s*')/g)].map(x => x[1]);
  for (const d of DIGITS) assert.ok(sysKeys.includes(d), `system fallbackMap 缺数字 ${d}（镜像滞后）`);
  assert.deepEqual([...sysKeys].sort(), [...HOTKEY_WHITELIST_KEYS].sort(), 'system 镜像逐键同源');

  const py = readFileSync(new URL('../python_service/dsh_physical/input.py', import.meta.url), 'utf8');
  const lit = py.match(/Key = Literal\[([\s\S]*?)\]/);
  assert.ok(lit, 'python Key Literal 块可定位');
  for (const d of DIGITS) {
    assert.ok(new RegExp(`"${d}"`).test(lit[1]), `python Key Literal 缺数字 "${d}"（声明面同步）`);
  }
  const km = py.match(/_KEY_MAP: dict\[str, str\] = \{([\s\S]*?)\n\}/);
  assert.ok(km, '_KEY_MAP 块可定位');
  assert.ok(/range\(0, 10\)/.test(km[1]), 'python _KEY_MAP 数字推导行在场（运行时面早已支持 0-9）');
});

// ═══ ⑤ 派发贯通：ctrl+0 / ctrl+1..9 过协议层并真实转发 system（离线 monkey-patch）═══

test('D-G57⑤: ctrl+0 与 ctrl+1..9 派发贯通——工具不再协议层拒，转发 system.pressHotkey', async () => {
  // 闸门 active（config 在场）：每个 ctrl+数字各放行并派发一次
  for (const d of DIGITS) {
    const r = JSON.parse(await exec(createPressHotkeyTool(hotkeyCfg))({ keys: ['ctrl', d] }));
    assert.equal(r.status, 'SUCCESS', `ctrl+${d} 必须放行（修复前：ToolArgsError）`);
    assert.equal(r.action, `Hotkey ctrl + ${d} pressed.`);
  }
  assert.equal(dispatched.length, DIGITS.length, '每个 ctrl+数字各派发一次');
  assert.deepEqual(dispatched[0], ['ctrl', '0'], 'ctrl+0 转发键序原样');
  // 零参装配（无 config 完全旧路径）同样贯通
  const bare = JSON.parse(await exec(createPressHotkeyTool())({ keys: ['ctrl', '0'] }));
  assert.equal(bare.status, 'SUCCESS');
  assert.deepEqual(dispatched[dispatched.length - 1], ['ctrl', '0']);
  // 多修饰键 + 数字（ctrl+shift+1 浏览器标签恢复 / IDE 导航）同样贯通
  const multi = JSON.parse(await exec(createPressHotkeyTool(hotkeyCfg))({ keys: ['ctrl', 'shift', '1'] }));
  assert.equal(multi.status, 'SUCCESS');
  assert.deepEqual(dispatched[dispatched.length - 1], ['ctrl', 'shift', '1']);
});

// ═══ ⑥ 黑名单边界不因数字扩员弱化（fail-closed 同 R2-2③）═══

test('D-G57⑥: 黑名单 invariant——ctrl+0/alt+1 净放行；alt+f4/meta 族仍拒（数字扩员不动黑名单）', () => {
  const csv = getHotkeyBlacklistCsv();
  // 数字和弦属应用内安全面 ⇒ 闸门放行 + 不命中黑名单（全等比较，无数字条目）
  for (const chord of [['ctrl', '0'], ['ctrl', '9'], ['alt', '1'], ['ctrl', 'shift', '5']]) {
    assert.ok(assertActionAllowed('press_hotkey', { keys: chord }, hotkeyCfg).allowed, `${chord.join('+')} 必须过闸`);
    assert.equal(hotkeyBlacklistHit(chord, csv), null, `${chord.join('+')} 不得命中黑名单`);
  }
  // 真危险和弦仍拒（黑名单语义逐字不动）
  for (const chord of [['alt', 'f4'], ['cmd', 'q'], ['ctrl', 'alt', 'delete'], ['ctrl', 'shift', 'esc'], ['alt', 'space']]) {
    assert.ok(hotkeyBlacklistHit(chord, csv) !== null, `${chord.join('+')} 必须仍命中黑名单`);
    const gate = assertActionAllowed('press_hotkey', { keys: chord }, hotkeyCfg);
    assert.ok(!gate.allowed && gate.reason === 'blacklisted-hotkey', `${chord.join('+')} 闸门必须仍拒`);
  }
});