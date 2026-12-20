#!/usr/bin/env node
// bench/verify.selftest.mjs — W2-3 离线自检(测试证据):node bench/verify.selftest.mjs
//
// 全程离线(无网络、无 DSH 会话、不驱动桌面交互),用临时目录构造**已知真假**的
// verify 块与模拟轨迹,断言:
//   A. E2 核查器谓词真假例(fs 真通道 + mock world 确定性事实源 + win32 真通道抽检)
//   B. 三态语义/组合子/通道错误分离/结构校验
//   C. E3 SPRT 三态判定 + 预算上限 + 边界公式(与 popupDetector 同式)
//   D. Wilson CI / 两比例 z 检验 / McNemar 精确检验的已知数值
//   E. suite-*.json 的 verify 块结构合法 + doctor 规则候选草稿字段
//   F. ΝΩ-39 统计功效:MDER/normalInv/Beta 共轭后验已知数值、flaky 后验一行、
//      suite sprt:{p0,p1} 覆写装载、n<20 拒判、bench_gate glob 白名单与计数硬门接线
//   G. ΠΑΝ-97/98/99:SPRT 双侧触发与最小样本(MIN_PASS_N)、compareWithBaseline 同总体
//      (共有子集)口径与无共有任务诚显拒绝、E2 盲区显性化(降格与 e2Coverage)
// 期望 exit 0;任一断言失败 exit 1 并列出全部失败项。
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';

import {
  validateVerifyBlock, evaluateVerify, evaluateCheck, expandPath, bindTaskStartedAt,
  createWindowsWorld, createMockWorld, buildDoctorRuleCandidate,
} from './verifyCore.mjs';
import {
  createRegressionGate, BernoulliSprt, wilsonCI, twoProportionTest, mcNemarExact, normalCdf,
  mder, normalInv, logBetaFn, betaInc, betaTailProb, MDER_MIN_N,
  SPRT_ALPHA, SPRT_BETA, SPRT_P0, SPRT_P1, MAX_RERUNS,
} from './sprtCore.mjs';

const failures = [];
const passed = [];
function ok(cond, label) {
  if (cond) { passed.push(label); }
  else { failures.push(label); console.error(`  FAIL: ${label}`); }
}
function eq(a, b, label) { ok(Object.is(a, b), `${label} (得 ${JSON.stringify(a)},期望 ${JSON.stringify(b)})`); }
function near(a, b, eps, label) { ok(Math.abs(a - b) <= eps, `${label} (得 ${a},期望 ${b}±${eps})`); }

const tmp = mkdtempSync(path.join(tmpdir(), 'w2bench-selftest-'));
const world = createWindowsWorld(); // fs 部分跨平台纯 Node;OS 命令类谓词在非 win32 会诚实报通道错误

console.log(`# W2-3 离线自检  tmp=${tmp}  platform=${process.platform}`);

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data) {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function officeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, xml] of entries) {
    const plain = Buffer.from(xml);
    const data = deflateRawSync(plain);
    const rawName = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(plain), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(rawName.length, 26);
    locals.push(local, rawName, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(plain), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(plain.length, 24);
    central.writeUInt16LE(rawName.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, rawName);
    offset += local.length + rawName.length + data.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

// ─── A5. Office OOXML 逻辑文本独立判分 ───
{
  const relNs = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const officeRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const wordNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const docx = path.join(tmp, 'office-selftest.docx');
  writeFileSync(docx, officeZip([
    ['[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ['_rels/.rels', `<Relationships xmlns="${relNs}"><Relationship Id="rId1" Type="${officeRel}/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/document.xml', `<w:document xmlns:w="${wordNs}"><w:body><w:p><w:r><w:t>Office </w:t></w:r><w:r><w:t>selftest</w:t></w:r></w:p><w:p><w:r><w:t>_x0041_</w:t></w:r></w:p></w:body></w:document>`],
  ]));
  const hit = await evaluateCheck({ kind: 'officeTextContains', path: docx, contains: 'Office selftest' }, world);
  eq(hit.status, 'pass', `A5 DOCX 合并段落 run 后命中逻辑文本 ${JSON.stringify(hit)}`);
  const literal = await evaluateCheck({ kind: 'officeTextContains', path: docx, contains: '_x0041_' }, world);
  eq(literal.status, 'pass', 'A5 DOCX 不施加 SpreadsheetML ST_Xstring 重写');

  const xlsx = path.join(tmp, 'office-selftest.xlsx');
  writeFileSync(xlsx, officeZip([
    ['[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`],
    ['_rels/.rels', `<Relationships xmlns="${relNs}"><Relationship Id="rId1" Type="${officeRel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<workbook xmlns="${sheetNs}" xmlns:r="${officeRel}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<Relationships xmlns="${relNs}"><Relationship Id="rId1" Type="${officeRel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${officeRel}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`],
    ['xl/worksheets/sheet1.xml', `<worksheet xmlns="${sheetNs}"><sheetData><row><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>`],
    ['xl/sharedStrings.xml', `<sst xmlns="${sheetNs}"><si><t>Referenced budget</t></si><si><t>GHOST-UNUSED</t></si></sst>`],
  ]));
  const referenced = await evaluateCheck({ kind: 'officeTextContains', path: xlsx, contains: 'Referenced budget' }, world);
  eq(referenced.status, 'pass', 'A5 XLSX 实际单元格引用的共享字符串命中');
  const unused = await evaluateCheck({ kind: 'officeTextContains', path: xlsx, contains: 'GHOST-UNUSED' }, world);
  eq(unused.status, 'fail', 'A5 XLSX 未引用共享字符串不得命中');
  const corrupt = path.join(tmp, 'office-corrupt.docx');
  writeFileSync(corrupt, readFileSync(docx).subarray(0, 80));
  const malformed = await evaluateCheck({ kind: 'officeTextContains', path: corrupt, contains: 'Office' }, world);
  eq(malformed.status, 'error', 'A5 损坏 ZIP ⇒ error 而非 fail');
  const absent = await evaluateCheck({ kind: 'officeTextContains', path: path.join(tmp, 'office-absent.xlsx'), contains: 'x' }, world);
  eq(absent.status, 'fail', 'A5 Office 文件缺席 ⇒ fail');
}

// ─── A1. 文件谓词真例 ───
{
  const good = path.join(tmp, 'good.txt');
  writeFileSync(good, 'W2-3 verify selftest payload: final-switch-test line\nDONE\n', 'utf8');
  const sha = createHash('sha256').update(readFileSync(good)).digest('hex');
  const r = await evaluateVerify({ checks: [
    { kind: 'fileExists', path: good, contains: 'final-switch-test', minBytes: 10 },
    { kind: 'fileExists', path: good, sha256: sha },
    { kind: 'fileExists', path: good, containsRegex: 'DONE\\s*$' },
    { kind: 'fileAbsent', path: path.join(tmp, 'no-such-file.txt') },
    { kind: 'dirExists', path: tmp },
  ] }, world);
  ok(r.pass === true, 'A1 文件谓词真例整体 pass');
  eq(r.counts.pass, 5, 'A1 五谓词全 pass');
  ok(r.channelError === false, 'A1 无通道错误');
  ok(r.channel === 'independent-local', 'A1 核查通道标识');

  // 假例逐项:内容不含/哈希不符/大小越界/存在性反转
  const bad = await evaluateVerify({ checks: [
    { kind: 'fileExists', path: good, contains: '绝不存在的子串XYZ' },
    { kind: 'fileExists', path: good, sha256: 'deadbeef' },
    { kind: 'fileExists', path: good, minBytes: 1 << 20 },
    { kind: 'fileAbsent', path: good },
    { kind: 'dirExists', path: good },
  ] }, world);
  ok(bad.pass === false, 'A1 文件谓词假例整体 fail');
  eq(bad.counts.fail, 5, 'A1 五谓词全 fail');
  eq(bad.checks[4].status, 'fail', 'A1 dirExists 对普通文件判 fail(形状谓词)');
}

// ─── A1b. 任务产物新鲜度:陈旧文件不得冒充本轮结果 ───
{
  const { runVerification } = await import('./verifyCore.mjs');
  const startedAt = '2026-01-01T00:00:00.000Z';
  const stale = path.join(tmp, 'stale-artifact.txt');
  const fresh = path.join(tmp, 'fresh-artifact.txt');
  writeFileSync(stale, 'STALE-ARTIFACT\n', 'utf8');
  writeFileSync(fresh, 'FRESH-ARTIFACT\n', 'utf8');
  utimesSync(stale, new Date('2025-12-31T23:59:59.000Z'), new Date('2025-12-31T23:59:59.000Z'));
  utimesSync(fresh, new Date('2026-01-01T00:00:01.000Z'), new Date('2026-01-01T00:00:01.000Z'));

  const matrix = await evaluateVerify({ checks: [
    { kind: 'fileExists', path: stale, contains: 'STALE', modifiedAfter: startedAt },
    { kind: 'fileExists', path: fresh, contains: 'FRESH', modifiedAfter: startedAt },
    { kind: 'fileExists', path: path.join(tmp, 'missing-artifact.txt'), modifiedAfter: startedAt },
  ] }, world);
  eq(matrix.checks[0].status, 'fail', 'A1b 任务开始前修改的匹配文件 ⇒ fail');
  eq(matrix.checks[1].status, 'pass', 'A1b 任务开始后修改的匹配文件 ⇒ pass');
  eq(matrix.checks[2].status, 'fail', 'A1b 新鲜度检查不救活缺失文件 ⇒ fail');
  eq(matrix.counts.fail, 2, 'A1b 陈旧+缺失共 2 fail');
  ok(matrix.channelError === false, 'A1b 新鲜度否定观察不是通道错误');

  const legacy = await evaluateCheck({ kind: 'fileExists', path: stale, contains: 'STALE' }, world);
  eq(legacy.status, 'pass', 'A1b 未标记 freshAfterTaskStart 的旧 suite 行为不变');
  const anyMode = await evaluateVerify({ mode: 'any', checks: [
    { kind: 'fileExists', path: stale, modifiedAfter: startedAt },
    { kind: 'fileExists', path: fresh },
  ] }, world);
  ok(anyMode.pass === true, 'A1b mode:any 仍可由另一真实 pass 成立');
  const allMode = await evaluateVerify({ mode: 'all', checks: [
    { kind: 'fileExists', path: stale, modifiedAfter: startedAt },
    { kind: 'fileExists', path: fresh },
  ] }, world);
  ok(allMode.pass === false, 'A1b mode:all 仍被任一 fail 否决');

  const noMtime = createMockWorld({ stat: async () => ({ ok: true, exists: true, isFile: true, isDir: false, size: 1, raw: 'stat without mtime' }) });
  const channel = await evaluateCheck({ kind: 'fileExists', path: stale, modifiedAfter: startedAt }, noMtime);
  eq(channel.status, 'error', 'A1b stat 缺 mtimeMs ⇒ error(通道不能证明新鲜度)');
  const channelBlock = await evaluateVerify({ checks: [{ kind: 'fileExists', path: stale, modifiedAfter: startedAt }] }, noMtime);
  ok(channelBlock.pass === false && channelBlock.channelError === true, 'A1b mtime 通道坏 ⇒ 整体不放行');

  const original = { checks: [{ kind: 'allOf', checks: [
    { kind: 'fileExists', path: 'x', freshAfterTaskStart: true },
    { kind: 'not', check: { kind: 'fileExists', path: 'y', freshAfterTaskStart: true, modifiedAfter: '2026-01-02T00:00:00.000Z' } },
  ] }] };
  const bound = bindTaskStartedAt(original, startedAt);
  eq(original.checks[0].checks[0].modifiedAfter, undefined, 'A1b 绑定不改写 suite 原对象');
  eq(bound.checks[0].checks[0].modifiedAfter, startedAt, 'A1b allOf 内递归绑定任务开始时间');
  eq(bound.checks[0].checks[1].check.modifiedAfter, '2026-01-02T00:00:00.000Z', 'A1b not 内递归绑定且保留更严显式时间');

  const staleRun = await runVerification({
    taskId: 'freshness/stale', verify: { checks: [{ kind: 'fileExists', path: stale, contains: 'STALE', freshAfterTaskStart: true }] },
    world, reportDir: path.join(tmp, 'freshness-stale-report'), captureScreenshot: false, taskStartedAt: startedAt,
  });
  eq(staleRun.result.pass, false, 'A1b runVerification 自动绑定后拒绝陈旧产物');
  eq(staleRun.result.checks[0].spec.modifiedAfter, startedAt, 'A1b 回执 spec 披露绑定后的 modifiedAfter');
  ok(staleRun.result.checks[0].raw.includes('mtime='), 'A1b 原始观察含 mtime 证据');
  const freshRun = await runVerification({
    taskId: 'freshness/fresh', verify: { checks: [{ kind: 'fileExists', path: fresh, contains: 'FRESH', freshAfterTaskStart: true }] },
    world, reportDir: path.join(tmp, 'freshness-fresh-report'), captureScreenshot: false, taskStartedAt: startedAt,
  });
  eq(freshRun.result.pass, true, 'A1b runVerification 接受本轮新鲜产物');
  let missingBindRejected = false;
  try {
    await runVerification({
      taskId: 'freshness/missing-bind', verify: { checks: [{ kind: 'fileExists', path: fresh, freshAfterTaskStart: true }] },
      world, reportDir: path.join(tmp, 'freshness-missing-bind-report'), captureScreenshot: false,
    });
  } catch { missingBindRejected = true; }
  ok(missingBindRejected, 'A1b freshAfterTaskStart 缺 taskStartedAt ⇒ fail-closed');

  ok(validateVerifyBlock({ checks: [{ kind: 'fileExists', path: 'x', modifiedAfter: startedAt, freshAfterTaskStart: true }] }).ok, 'A1b 合法新鲜度声明通过');
  ok(!validateVerifyBlock({ checks: [{ kind: 'fileExists', path: 'x', modifiedAfter: 'not-a-date' }] }).ok, 'A1b 非法 modifiedAfter 拒绝');
  ok(!validateVerifyBlock({ checks: [{ kind: 'fileExists', path: 'x', freshAfterTaskStart: 'yes' }] }).ok, 'A1b 非 boolean freshAfterTaskStart 拒绝');
  ok(!validateVerifyBlock({ checks: [{ kind: 'dirExists', path: 'x', modifiedAfter: startedAt }] }).ok, 'A1b 新鲜度字段不得静默用到非 fileExists');
}

// ─── A2. %VAR% 展开 ───
{
  process.env.W2_SELFTEST_VAR = tmp;
  const r = await evaluateVerify({ checks: [{ kind: 'fileExists', path: '%W2_SELFTEST_VAR%/good.txt' }] }, world);
  ok(r.pass === true, 'A2 %VAR% 展开后命中真文件');
  eq(expandPath('%W2_UNDEFINED_VAR_XYZ%\\x'), '%W2_UNDEFINED_VAR_XYZ%\\x', 'A2 未定义变量原样保留(不吞不猜)');
  if (process.platform === 'win32') {
    process.env.W2_SELFTEST_REG_KEY = 'Environment';
    const registry = createWindowsWorld();
    const present = await evaluateVerify({ checks: [
      { kind: 'registryKey', hive: 'HKCU', key: '%W2_SELFTEST_REG_KEY%' },
    ] }, registry);
    ok(present.pass === true, 'A2 registryKey %VAR% 展开后命中真实 HKCU\\Environment');
    const absent = await evaluateVerify({ checks: [
      { kind: 'registryKey', hive: 'HKCU', key: '%W2_UNDEFINED_REG_KEY_XYZ%' },
    ] }, registry);
    eq(absent.checks[0].status, 'fail', 'A2 registryKey 未定义变量原样查询并诚实缺席');
  }
}

// ─── A3. mock world:进程/窗口/注册表/env 谓词真假表 ───
{
  const mock = createMockWorld({
    listProcesses: async () => ({ ok: true, items: [{ name: 'notepad.exe', pid: 123 }, { name: 'Code.exe', pid: 456 }], raw: 'mock tasklist' }),
    listWindowTitles: async () => ({ ok: true, titles: ['无标题 - 记事本', 'Google Chrome'], raw: 'mock windows' }),
    queryRegistry: async (hive, key, value) => key === 'Software\\W2Present'
      ? { ok: true, exists: true, hasValue: true, data: value === 'Counter' ? '42' : 'x', type: 'REG_SZ', raw: 'mock reg present' }
      : { ok: true, exists: false, data: null, type: null, raw: 'mock reg absent' },
    env: async (name) => ({ ok: true, value: name === 'W2PATH' ? 'C:\\Windows;C:\\tools' : undefined, raw: 'mock env' }),
  });
  const truthy = await evaluateVerify({ checks: [
    { kind: 'processRunning', name: 'Notepad.EXE' },          // 大小写不敏感
    { kind: 'processAbsent', name: 'mspaint.exe' },
    { kind: 'windowExists', titleRegex: '记事本|Notepad' },
    { kind: 'windowAbsent', titleRegex: '计算器|Calculator' },
    { kind: 'registryKey', hive: 'HKCU', key: 'Software\\W2Present' },
    { kind: 'registryValue', hive: 'HKCU', key: 'Software\\W2Present', value: 'Counter', equals: '42' },
    { kind: 'registryKey', hive: 'HKCU', key: 'Software\\W2Absent', exists: false }, // 断言缺席
    { kind: 'envVar', name: 'W2PATH', contains: 'windows' },   // 大小写不敏感包含
    { kind: 'windowCount', titleRegex: '记事本|Notepad', equals: 1 }, // W8-B7:mock 两窗中记事本域恰 1
    { kind: 'windowCount', titleRegex: '.', gte: 1, lte: 3 },          // W8-B7:gte+lte 组合区间(实测 2)
  ] }, mock);
  ok(truthy.pass === true && truthy.counts.pass === 10, `A3 mock 真例 10 谓词全 pass(得 ${JSON.stringify(truthy.counts)})`);
  eq(truthy.checks[8].status, 'pass', 'A3 windowCount equals 真例(记事本域=1)');
  eq(truthy.checks[9].status, 'pass', 'A3 windowCount gte+lte 区间真例(全窗 2 ∈ [1,3])');

  const falsy = await evaluateVerify({ checks: [
    { kind: 'processRunning', name: 'mspaint.exe' },
    { kind: 'processAbsent', name: 'notepad.exe' },
    { kind: 'windowExists', titleRegex: '计算器' },
    { kind: 'windowAbsent', titleRegex: '记事本' },
    { kind: 'registryKey', hive: 'HKCU', key: 'Software\\W2Absent' },
    { kind: 'registryValue', hive: 'HKCU', key: 'Software\\W2Present', value: 'Counter', equals: '999' },
    { kind: 'registryValue', hive: 'HKCU', key: 'Software\\W2Absent', value: 'Whatever' },
    { kind: 'envVar', name: 'W2_MISSING', contains: 'x' },
    { kind: 'windowCount', titleRegex: 'Chrome', equals: 0 },  // W8-B7:实测 1,equals=0 假
    { kind: 'windowCount', titleRegex: '记事本', gte: 2 },      // W8-B7:实测 1,gte=2 假
  ] }, mock);
  ok(falsy.pass === false && falsy.counts.fail === 10, `A3 mock 假例 10 谓词全 fail(得 ${JSON.stringify(falsy.counts)})`);
  eq(falsy.checks[8].status, 'fail', 'A3 windowCount equals 假例(Chrome 域=1≠0)');
  eq(falsy.checks[9].status, 'fail', 'A3 windowCount gte 假例(记事本域 1<2)');
}

// ─── A4. mock world 未覆盖方法 ⇒ 通道错误(fail/error 严格分离) ───
{
  const broken = createMockWorld({ stat: async () => { throw new Error('disk channel down'); } });
  const r = await evaluateVerify({ checks: [{ kind: 'fileExists', path: 'C:\\whatever' }] }, broken);
  eq(r.checks[0].status, 'error', 'A4 观察命令异常 ⇒ status=error(非 fail)');
  ok(r.pass === false && r.channelError === true, 'A4 通道坏 ⇒ 整体不放行(pass=false + channelError)');
  const partial = await evaluateVerify({ checks: [{ kind: 'envVar', name: 'PATH' }] }, createWindowsWorld());
  ok(partial.pass === true, 'A4 envVar 真通道 pass');
}

// ─── A6. D-G82:present 类谓词持续时间语义(holdMs 双采样;纯加法,无 holdMs 零回归) ───
{
  const HOLD = 15;
  const seq = (method, samples) => {
    let calls = 0;
    const w = createMockWorld({ [method]: async () => { const s = samples[Math.min(calls, samples.length - 1)]; calls += 1; return s; } });
    return { w, calls: () => calls };
  };
  const win = (titles, raw) => ({ ok: true, titles, raw });
  // 两采皆在 ⇒ pass + 双采样 + raw 含复采标记
  const both = seq('listWindowTitles', [win(['记事本'], 'w-t0'), win(['记事本'], 'w-t1')]);
  const rp = await evaluateCheck({ kind: 'windowExists', titleRegex: '记事本', holdMs: HOLD }, both.w);
  eq(rp.status, 'pass', 'A6 windowExists holdMs 两采皆在 ⇒ pass');
  eq(both.calls(), 2, 'A6 holdMs>0 ⇒ 双采样');
  ok(rp.raw.includes('w-t0') && rp.raw.includes('w-t1') && rp.raw.includes(`hold ${HOLD}ms`), 'A6 raw 含两次采样 + 复采标记');
  // t0 在 t1 逝 ⇒ fail(持续时间未守住)
  const gone = seq('listWindowTitles', [win(['记事本'], 'w-t0'), win([], 'w-t1')]);
  const rf = await evaluateCheck({ kind: 'windowExists', titleRegex: '记事本', holdMs: HOLD }, gone.w);
  eq(rf.status, 'fail', 'A6 windowExists holdMs t1 逝 ⇒ fail');
  eq(gone.calls(), 2, 'A6 t1 复采在场');
  // t0 即缺席 ⇒ fail-fast 单采样(anti-cheat:holdMs 不得救活 t0 失败)
  const absent = seq('listWindowTitles', [win([], 'w-t0'), win(['记事本'], 'w-t1')]);
  const ra = await evaluateCheck({ kind: 'windowExists', titleRegex: '记事本', holdMs: HOLD }, absent.w);
  eq(ra.status, 'fail', 'A6 t0 缺席 ⇒ fail(holdMs 不救活)');
  eq(absent.calls(), 1, 'A6 fail-fast:t0 失败即停,不复采');
  // processRunning 对称
  const pBoth = seq('listProcesses', [{ ok: true, items: [{ name: 'notepad.exe', pid: 1 }], raw: 'p-t0' }, { ok: true, items: [{ name: 'notepad.exe', pid: 1 }], raw: 'p-t1' }]);
  const rpb = await evaluateCheck({ kind: 'processRunning', name: 'notepad.exe', holdMs: HOLD }, pBoth.w);
  eq(rpb.status, 'pass', 'A6 processRunning holdMs 两采皆在 ⇒ pass');
  eq(pBoth.calls(), 2, 'A6 processRunning 双采样');
  // 无 holdMs ⇒ 单采样,回执逐字节不变(零回归)
  const single = seq('listWindowTitles', [win(['无标题 - 记事本', 'Chrome'], 'mock windows')]);
  const rs = await evaluateCheck({ kind: 'windowExists', titleRegex: '记事本' }, single.w);
  eq(rs.status, 'pass', 'A6 无 holdMs ⇒ pass');
  eq(single.calls(), 1, 'A6 无 holdMs ⇒ 单采样(零回归)');
  eq(rs.observed, '命中:无标题 - 记事本', 'A6 无 holdMs observed 逐字节不变');
  eq(rs.raw, 'mock windows', 'A6 无 holdMs raw 逐字节不变');
  // holdMs=0 ⇒ 单采样(与缺席等价)
  const zero = seq('listWindowTitles', [win(['记事本'], 'only')]);
  const rz = await evaluateCheck({ kind: 'windowExists', titleRegex: '记事本', holdMs: 0 }, zero.w);
  eq(rz.status, 'pass', 'A6 holdMs=0 ⇒ pass');
  eq(zero.calls(), 1, 'A6 holdMs=0 ⇒ 单采样');
}

// ─── B1. 组合子与 mode ───
{
  const mock = createMockWorld({
    listProcesses: async () => ({ ok: true, items: [{ name: 'node.exe', pid: 1 }], raw: 'mock' }),
    listWindowTitles: async () => ({ ok: true, titles: [], raw: 'mock' }),
  });
  const notR = await evaluateVerify({ checks: [{ kind: 'not', check: { kind: 'processRunning', name: 'mspaint.exe' } }] }, mock);
  ok(notR.pass === true, 'B1 not:取反缺席进程 ⇒ pass');
  const notErr = await evaluateVerify({ checks: [{ kind: 'not', check: { kind: 'registryKey', key: 'x' } }] }, mock); // mock 无 registry ⇒ error
  eq(notErr.checks[0].status, 'error', 'B1 not:通道错误穿透(取反不能把 error 变好)');
  const anyOf = await evaluateVerify({ mode: 'any', checks: [
    { kind: 'processRunning', name: 'mspaint.exe' },
    { kind: 'processRunning', name: 'node.exe' },
  ] }, mock);
  ok(anyOf.pass === true, 'B1 mode=any:一真即真');
  const allOf = await evaluateVerify({ checks: [
    { kind: 'allOf', checks: [{ kind: 'processRunning', name: 'node.exe' }, { kind: 'processAbsent', name: 'a.exe' }] },
    { kind: 'anyOf', checks: [{ kind: 'processRunning', name: 'zz.exe' }, { kind: 'processAbsent', name: 'zz.exe' }] },
  ] }, mock);
  ok(allOf.pass === true, 'B1 allOf/anyOf 嵌套');
}

// ─── B2. 结构校验(fail-fast:坏声明跑前暴露) ───
{
  ok(validateVerifyBlock({ checks: [{ kind: 'fileExists', path: 'C:\\x' }] }).ok === true, 'B2 合法块通过');
  ok(validateVerifyBlock({}).ok === false, 'B2 缺 checks 拒绝');
  ok(validateVerifyBlock({ checks: [{ kind: 'fileExists' }] }).errors.some((e) => e.includes('path')), 'B2 缺 path 拒绝');
  ok(validateVerifyBlock({ checks: [{ kind: 'telepathyExists' }] }).errors.some((e) => e.includes('未登记')), 'B2 未登记 kind 拒绝(resultContract 同律:不瞎猜)');
  ok(validateVerifyBlock({ checks: [{ kind: 'windowExists', titleRegex: '(' }] }).ok === false, 'B2 非法正则拒绝');
  ok(validateVerifyBlock({ checks: [{ kind: 'fileExists', path: 'x' }] , mode: 'sometimes' }).ok === false, 'B2 非法 mode 拒绝');
  // W8-B7:windowCount 结构合法性(fail-fast 双保险:suite 声明错在跑前暴露)
  ok(validateVerifyBlock({ checks: [{ kind: 'windowCount', titleRegex: '记事本', equals: 1 }] }).ok === true, 'B2 windowCount 合法块通过');
  ok(validateVerifyBlock({ checks: [{ kind: 'windowCount', equals: 0 }] }).errors.some((e) => e.includes('titleRegex')), 'B2 windowCount 缺 titleRegex 拒绝(顶层总数含系统窗口,恒噪声)');
  ok(validateVerifyBlock({ checks: [{ kind: 'windowCount', titleRegex: 'x' }] }).errors.some((e) => e.includes('比较子')), 'B2 windowCount 缺 equals/gte/lte 拒绝');
  ok(validateVerifyBlock({ checks: [{ kind: 'windowCount', titleRegex: 'x', equals: -1 }] }).ok === false, 'B2 windowCount 负数拒绝');
  ok(validateVerifyBlock({ checks: [{ kind: 'windowCount', titleRegex: 'x', gte: 1.5 }] }).ok === false, 'B2 windowCount 非整数拒绝');
  ok(validateVerifyBlock({ checks: [{ kind: 'windowCount', titleRegex: '(', lte: 2 }] }).ok === false, 'B2 windowCount 非法正则拒绝');
  // D-G82:holdMs 结构合法性(非负有限数;fail-fast 跑前暴露,不烧真机预算)
  ok(validateVerifyBlock({ checks: [{ kind: 'windowExists', titleRegex: 'x', holdMs: 100 }] }).ok === true, 'B2 windowExists holdMs 合法块通过');
  ok(validateVerifyBlock({ checks: [{ kind: 'processRunning', name: 'x', holdMs: 0 }] }).ok === true, 'B2 processRunning holdMs=0 合法');
  ok(validateVerifyBlock({ checks: [{ kind: 'windowExists', titleRegex: 'x', holdMs: -1 }] }).errors.some((e) => e.includes('holdMs')), 'B2 负 holdMs 拒绝');
  ok(validateVerifyBlock({ checks: [{ kind: 'windowExists', titleRegex: 'x', holdMs: '100' }] }).errors.some((e) => e.includes('holdMs')), 'B2 非数值 holdMs 拒绝');
  ok(validateVerifyBlock({ checks: [{ kind: 'processRunning', name: 'x', holdMs: Infinity }] }).errors.some((e) => e.includes('holdMs')), 'B2 Infinity holdMs 拒绝');
  const runtime = await evaluateCheck({ kind: 'telepathyExists' }, createMockWorld());
  eq(runtime.status, 'error', 'B2 运行期未登记 kind ⇒ error(双防线)');
  const wcErr = await evaluateCheck({ kind: 'windowCount', titleRegex: 'x', equals: 0 }, createMockWorld());
  eq(wcErr.status, 'error', 'B2 windowCount 通道坏(listWindowTitles 未提供)⇒ error 非 fail(与 A4 同律)');
}

// ─── C1. SPRT 边界公式与 popupDetector 同式 ───
{
  const s = new BernoulliSprt();
  near(s.acceptBound, Math.log((1 - SPRT_BETA) / SPRT_ALPHA), 1e-12, 'C1 A=ln((1−β)/α)');
  near(s.rejectBound, Math.log(SPRT_BETA / (1 - SPRT_ALPHA)), 1e-12, 'C1 B=ln(β/(1−α))');
  near(s.acceptBound, Math.log(19), 1e-9, 'C1 α=β=0.05 ⇒ A=ln(19)≈2.944(popupDetector 注释同值)');
  near(SPRT_P1 / SPRT_P0, 0.8 / 0.3, 1e-12, 'C1 默认 P0=0.30 P1=0.80');
}

// ─── C2. 三态判定(序贯收口) ───
{
  // 三连败 ⇒ deterministic-fail(LLR 3×ln(0.2/0.7)≈−3.76 ≤ B≈−2.94)
  const g1 = createRegressionGate();
  let st = g1.push(false);
  eq(st.action, 'continue', 'C2 单败不收口(P0=0.30 给复跑通道开口)');
  st = g1.push(false);
  eq(st.action, 'continue', 'C2 两败仍不收口(LLR≈−2.51 > −2.94)');
  st = g1.push(false);
  eq(st.action, 'settled', 'C2 三败收口');
  eq(st.verdict.verdict, 'deterministic-fail', 'C2 deterministic-fail');
  eq(st.verdict.runs, 3, 'C2 预算节俭:3 次运行即停(期望样本量最优性)');
  ok(st.verdict.ci.low <= st.verdict.pHat && st.verdict.pHat <= st.verdict.ci.high, 'C2 CI 包含 p̂');
  eq(st.verdict.posterior, undefined, 'C2 deterministic-fail 不附 Beta 后验');

  // ΠΑΝ-97:首发通过不再 n=1 放行 —— 双侧触发,零失败须凑满 MIN_PASS_N=5 才收口
  const g2 = createRegressionGate();
  st = g2.push(true);
  eq(st.action, 'continue', 'C2 首发通过不收口(ΠΑΝ-97 双侧化:n=1 不得判 deterministic-pass)');
  st = g2.push(true); st = g2.push(true); st = g2.push(true);
  eq(st.action, 'continue', 'C2 四连过仍不收口(n=4 < MIN_PASS_N=5)');
  st = g2.push(true);
  eq(st.action, 'settled', 'C2 五连过收口(n=5 达最小样本下限)');
  eq(st.verdict.verdict, 'deterministic-pass', 'C2 deterministic-pass ⇔ 零失败且 n≥MIN_PASS_N');
  eq(st.verdict.runs, 5, 'C2 deterministic-pass 最小样本 n=5');
  eq(st.verdict.flavor, 'zero-failure', 'C2 flavor=zero-failure');
  eq(st.verdict.posterior, undefined, 'C2 deterministic-pass 不附 Beta 后验(零失败无比例可言)');
  ok(st.verdict.ci && st.verdict.ci.n === 5, 'C2 收口报告附 Wilson CI(n=5)');

  // ΠΑΝ-97:零失败但复跑预算凑不满下限 ⇒ flaky(below-min-sample),不得冒称确定性
  const g2b = createRegressionGate({ maxReruns: 2 }); // 最多 1+2=3 跑 < 5
  st = g2b.push(true); st = g2b.push(true); st = g2b.push(true);
  eq(st.action, 'settled', 'C2 预算耗尽强制收口(零失败也不例外)');
  eq(st.verdict.verdict, 'flaky', 'C2 零失败 n=3 < 5 ⇒ 只能 flaky(ΠΑΝ-97)');
  eq(st.verdict.flavor, 'below-min-sample', 'C2 flavor=below-min-sample');

  // 1 败 + 连过 ⇒ SPRT 接受 H1 但有失败 ⇒ flaky(high-rate),不冒充 deterministic-pass
  const g3 = createRegressionGate();
  st = g3.push(false);
  let n3 = 1;
  while (st.action === 'continue') { n3 += 1; st = g3.push(true); }
  eq(st.verdict.verdict, 'flaky', 'C2 有失败观测的 H1 接受 ⇒ flaky(统计诚实)');
  eq(st.verdict.flavor, 'high-rate', 'C2 flavor=high-rate');
  near(st.verdict.pHat, (n3 - 1) / n3, 1e-4, `C2 p̂=${n3 - 1}/${n3}`);
  eq(st.verdict.sprt.decision, 'H1', 'C2 SPRT 判 H1');
  // ΝΩ-39:flaky 态附 Beta 共轭后验一行 P(p>0.8|data)(均匀先验 ⇒ Beta(6,2),手算 0.4233)
  ok(st.verdict.posterior && st.verdict.posterior.threshold === SPRT_P1, 'C2 flaky 附后验(threshold=H1 p1)');
  near(st.verdict.posterior.pAbove, 0.4233, 0.001, 'C2 P(p>0.8|data)=Beta(6,2) 上尾手算 0.4233(1败5过)');

  // 交替胜负至预算耗尽 ⇒ flaky(indifference-zone)
  const g4 = createRegressionGate();
  st = g4.push(false);
  let i = 0;
  while (st.action === 'continue') { i += 1; st = g4.push(i % 2 === 1); }
  eq(st.verdict.verdict, 'flaky', 'C2 无差别区 ⇒ flaky');
  eq(st.verdict.flavor, 'indifference-zone', 'C2 flavor=indifference-zone');
  eq(st.verdict.runs, 1 + MAX_RERUNS, `C2 预算上限强制(总运行=${1 + MAX_RERUNS})`);
  near(st.verdict.pHat, 3 / 6, 1e-4, 'C2 p̂=3/6');
  ok(st.verdict.ci.high - st.verdict.ci.low > 0.3, 'C2 小样本 CI 宽(Wilson 不假装精度)');
  ok(st.verdict.posterior && st.verdict.posterior.pAbove >= 0 && st.verdict.posterior.pAbove <= 1,
    `C2 indifference-zone 亦附后验一行(得 ${st.verdict.posterior?.pAbove},Beta(4,4) 上尾)`);
}

// ─── C3. ΝΩ-39:suite 参数域 —— sprt:{p0,p1} 覆写装载(loadSuite 纯函数) ───
{
  const { loadSuite } = await import('./battery.mjs'); // import 守卫:不触发 main
  const arr = loadSuite([{ id: 'x' }, { id: 'y' }]);
  eq(arr.sprt, null, 'C3 数组旧格式:sprt=null(缺省保持 0.30/0.80)');
  eq(arr.tasks.length, 2, 'C3 数组旧格式任务透传');
  const ov = loadSuite({ sprt: { p0: 0.6, p1: 0.9 }, tasks: [{ id: 'x' }] });
  eq(ov.sprt.p0, 0.6, 'C3 新格式 sprt.p0 覆写');
  eq(ov.sprt.p1, 0.9, 'C3 新格式 sprt.p1 覆写(README 建议值 0.60/0.90)');
  eq(ov.tasks.length, 1, 'C3 新格式任务透传');
  const half = loadSuite({ sprt: { p1: 0.9 }, tasks: [] });
  eq(half.sprt.p0, undefined, 'C3 半覆写:缺省键不代填(装载器不猜,生效值由 battery 合成)');
  eq(half.sprt.p1, 0.9, 'C3 半覆写:显式键透传');
  const noSprt = loadSuite({ tasks: [{ id: 'x' }] });
  eq(noSprt.sprt, null, 'C3 新格式缺 sprt 块 = 缺省域');
  const throws = (v) => { try { loadSuite(v); return false; } catch { return true; } };
  ok(throws({ sprt: { p0: 0.9, p1: 0.6 }, tasks: [] }), 'C3 p0≥p1 拒绝(与 BernoulliSprt 同律 fail-fast)');
  ok(throws({ sprt: { p0: 0.3, alpha: 0.01 }, tasks: [] }), 'C3 未登记键拒绝(resultContract 同律)');
  ok(throws({ sprt: [], tasks: [] }), 'C3 sprt 非对象拒绝');
  ok(throws({ sprt: { p0: 'x', p1: 0.9 }, tasks: [] }), 'C3 非数值拒绝');
  ok(throws({ nope: 1 }), 'C3 既非数组又无 tasks 拒绝');
  // 覆写域真正进门:α/β 不变 ⇒ 边界不变;p0/p1 变 ⇒ 每步 LLR 增量变
  const g = createRegressionGate({ p0: 0.6, p1: 0.9 });
  near(g.sprtState().bounds.accept, 2.9444, 1e-12, 'C3 覆写只动假设域,α/β 边界不变(A=ln19=2.9444)');
  g.push(true);
  near(g.sprtState().logLikelihoodRatio, Math.log(0.9 / 0.6), 1e-4, 'C3 单过 LLR=ln(p1/p0)=ln(0.9/0.6)≈0.405');
}

// ─── D. 统计函数已知数值 ───
{
  // 手算:10/50 vs 20/50 ⇒ z≈−2.182,p≈0.0291(双侧)
  const t = twoProportionTest(10, 50, 20, 50);
  near(t.z, -2.1822, 0.001, 'D1 z 值(手算 −2.182)');
  near(t.p, 0.0291, 0.0005, 'D1 p 值(手算 0.0291)');
  eq(twoProportionTest(5, 10, 5, 10).p, 1, 'D1 同比例 ⇒ p=1');
  ok(twoProportionTest(0, 10, 10, 10).p < 0.001, 'D1 极端差 ⇒ p<0.001');
  near(normalCdf(0), 0.5, 1e-9, 'D1 Φ(0)=0.5');
  near(normalCdf(1.959963984540054), 0.975, 1e-4, 'D1 Φ(1.96)=0.975');
  // McNemar 精确:b=0,c=3 ⇒ p=2×(1/8)=0.25
  near(mcNemarExact(0, 3).p, 0.25, 1e-9, 'D2 McNemar(0,3)=0.25');
  eq(mcNemarExact(0, 0).p, 1, 'D2 无不一致对 ⇒ p=1');
  // Wilson:9/10 ⇒ 约 [0.596, 0.982](手算:z=1.95996,denom=1.38415,half=0.19314)
  const ci = wilsonCI(9, 10);
  near(ci.low, 0.5959, 0.001, 'D3 Wilson 9/10 下界');
  near(ci.high, 0.9821, 0.001, 'D3 Wilson 9/10 上界');
  const w1 = wilsonCI(5, 10), w2 = wilsonCI(50, 100);
  ok(w2.high - w2.low < w1.high - w1.low, 'D3 CI 随 n 收窄');
  ok(wilsonCI(0, 5).low === 0 && wilsonCI(0, 5).high > 0, 'D3 0 失败的 CI 不塌缩到 [0,0]');
}

// ─── D4. ΝΩ-39:正态分位与 MDER 已知数值(手算锚点) ───
{
  near(normalInv(0.8), 0.8416212, 1e-6, 'D4 Φ⁻¹(0.8)=0.8416212(power=0.80 的 z)');
  near(normalInv(0.975), 1.9599640, 1e-6, 'D4 Φ⁻¹(0.975)=1.9599640(双侧 α=0.05 的 z,与 WILSON_Z 同值)');
  near(normalInv(0.6), 0.2533475, 1e-6, 'D4 Φ⁻¹(0.6)=0.2533475');
  near(normalCdf(normalInv(0.37)), 0.37, 1e-6, 'D4 CDF∘Φ⁻¹ 往返恒等(两级近似的合成误差 ≤1e-6)');
  // MDER 手算:z 和 = 1.9599640+0.8416212 = 2.8015852;se=sqrt(0.25(1/n1+1/n2))
  //   26 vs 4:se=sqrt(0.25×(1/26+1/4))=sqrt(0.0721154)=0.2685433 ⇒ 0.7523470
  near(mder(26, 4), 0.7523, 1e-9, 'D4 MDER(26,4)=0.7523 手算(suite-4 的 26 任务 vs suite-4c 的 4 任务:只看得见 75pt 级差异)');
  //   26 vs 26:se=sqrt(0.25×2/26)=0.1386750 ⇒ 0.3885100
  near(mder(26, 26), 0.3885, 1e-9, 'D4 MDER(26,26)=0.3885 手算(同尺寸对照)');
  near(mder(100, 100), 0.1981, 1e-9, 'D4 MDER(100,100)=0.1981 手算(se=0.0707107)');
  eq(mder(1, 1), 1, 'D4 n=1:1 原始值 1.9808 ⇒ 夹 [0,1] 上限');
  eq(mder(3, 2), 1, 'D4 小 suite 夹上限(MDER=1:只有全过/全表的差异可见)');
  ok(mder(52, 52) < mder(26, 26), 'D4 MDER 随 n 单调收窄(功效随样本增大)');
  near(mder(20, 20, 0.05, 0.9), 0.5125, 1e-3, 'D4 α/power 可参数化(power=0.90:z 和 3.2415 × se 0.1581 = 0.5125)');
  eq(MDER_MIN_N, 20, 'D4 拒判阈值常量 MDER_MIN_N=20');
  const throws = (fn) => { try { fn(); return false; } catch { return true; } };
  ok(throws(() => mder(0, 5)), 'D4 n=0 拒绝');
  ok(throws(() => mder(10, 10, 0.05, 0.3)), 'D4 power≤0.5 拒绝(无意义检验)');
  ok(throws(() => mder(10, 10, 1.5, 0.8)), 'D4 α∉(0,1) 拒绝');
  ok(throws(() => mder(10.5, 10)), 'D4 非整数 n 拒绝');
}

// ─── D5. ΝΩ-39:Beta 共轭后验已知数值(logGamma 手写 + 正则化不完全 Beta 连分式) ───
{
  near(logBetaFn(1, 1), 0, 1e-12, 'D5 logB(1,1)=0(均匀先验的归一化)');
  near(logBetaFn(2, 2), Math.log(1 / 6), 1e-12, 'D5 logB(2,2)=ln(1/6)');
  near(betaInc(0.5, 1, 1), 0.5, 1e-9, 'D5 I_0.5(1,1)=0.5(均匀分布中位)');
  near(betaInc(0.8, 3, 3), 0.9421, 0.0001, 'D5 I_0.8(3,3)=30∫₀^0.8 p²(1−p)²dp=0.94208(手算)');
  // 手算闭式:均匀先验 Beta(1,1) ⇒ 后验 Beta(k+1,n−k+1),上尾可积
  near(betaTailProb(0.8, 0, 1), 0.04, 1e-9, 'D5 0/1 过 ⇒ Beta(1,2) 上尾 =(1−0.8)²=0.04');
  near(betaTailProb(0.8, 1, 1), 0.36, 1e-9, 'D5 1/1 过 ⇒ Beta(2,1) 上尾 =1−0.8²=0.36');
  near(betaTailProb(0.8, 9, 10), 0.6779, 0.0001, 'D5 9/10 ⇒ Beta(10,2) 上尾 =110[(1−.8¹⁰)/10−(1−.8¹¹)/11]=0.6779');
  near(betaTailProb(0.8, 2, 4), 0.0579, 0.0001, 'D5 2/4 ⇒ Beta(3,3) 上尾 =1−30[.8³/3−.8⁴/2+.8⁵/5]=0.0579');
  near(betaTailProb(0.8, 5, 6), 0.4233, 0.0001, 'D5 5/6 ⇒ Beta(6,2) 上尾 手算 0.4233(与 C2 门输出同值)');
  ok(betaTailProb(0.8, 8, 10) < betaTailProb(0.8, 9, 10), 'D5 后验随通过数单调升');
  ok(betaTailProb(0.8, 0, 10) < 0.001, 'D5 全败 ⇒ P(p>0.8|data)≈0');
  near(betaTailProb(0.8, 10, 10), 0.9141, 0.0001, 'D5 全过 ⇒ Beta(11,1) 上尾 =1−0.8¹¹=0.9141(高但确不为 1 —— 统计诚实)');
  const throws2 = (fn) => { try { fn(); return false; } catch { return true; } };
  ok(throws2(() => betaTailProb(0.8, 11, 10)), 'D5 k>n 拒绝');
  ok(throws2(() => betaTailProb(1.2, 1, 2)), 'D5 threshold∉(0,1) 拒绝');
  ok(throws2(() => betaTailProb(0.8, 1, 0)), 'D5 n=0 拒绝');
}

// ─── E1. suite-*.json 的 verify 块结构合法(fail-fast 通道的自证;ΝΩ-39 起经 loadSuite 归一化) ───
{
  const { loadSuite } = await import('./battery.mjs');
  const benchDir = fileURLToPath(new URL('./', import.meta.url));
  const files = readdirSync(benchDir).filter((f) => /^suite-.*\.json$/.test(f));
  ok(files.length > 0, `E1 发现 suite 文件(${files.length} 个)`);
  let verifyBlocks = 0;
  for (const f of files) {
    const { tasks } = loadSuite(JSON.parse(readFileSync(path.join(benchDir, f), 'utf8')));
    for (const t of tasks) {
      if (!t.verify) continue;
      verifyBlocks += 1;
      const v = validateVerifyBlock(t.verify);
      ok(v.ok, `E1 ${f}#${t.id} verify 块合法${v.ok ? '' : ':' + v.errors.join('; ')}`);
    }
  }
  ok(verifyBlocks >= 3, `E1 至少 3 个 verify 块示例(得 ${verifyBlocks})`);
}

// ─── E2. doctor 规则候选草稿 ───
{
  const mock = createMockWorld({ listProcesses: async () => ({ ok: true, items: [], raw: 'mock 空 tasklist' }) });
  const vr = await evaluateVerify({ checks: [{ kind: 'processRunning', name: 'notepad.exe' }] }, mock);
  const cand = buildDoctorRuleCandidate({
    suiteFile: 'bench/suite-w2.json', task: { id: 'demo-task', expect: ['switch_window'] },
    runRecord: { failedExpectations: [], toolErrors: 0, turnErrors: 0, sessionId: 's-demo' },
    verifyResult: vr, gateVerdict: { verdict: 'deterministic-fail', runs: 3, pHat: 0, ci: wilsonCI(0, 3), rationale: 'x' },
  });
  ok(cand.schema === 'doctor-rule-candidate/draft-1', 'E2 候选 schema');
  ok(cand.status === 'needs-human-distillation', 'E2 候选须人工蒸馏(不自动入库)');
  eq(cand.failingPredicates.length, 1, 'E2 失败谓词入草稿');
  ok(cand.hypothesis.includes('自报'), 'E2 轨迹匹配+核查失败 ⇒ 假阳性自报假设(说明假设)');
  eq(cand.proposedRule.severity, 'critical', 'E2 deterministic-fail ⇒ critical');
  ok(cand.reproduction.ci.low <= cand.reproduction.pHat, 'E2 复现块带 CI');
}

// ─── A5. win32 真通道抽检(tasklist/reg/env/screenshot —— 本机为 win32 时执行) ───
if (process.platform === 'win32') {
  const r = await evaluateVerify({ checks: [
    { kind: 'processRunning', name: 'node.exe' },   // 自检本身跑在 node 下 —— tasklist 必有 node.exe
    { kind: 'processAbsent', name: 'w2-no-such-proc-xyz.exe' },
    { kind: 'registryKey', hive: 'HKCU', key: 'Environment' }, // 每用户必有
    { kind: 'registryKey', hive: 'HKCU', key: 'Software\\W2-No-Such-Key-XYZ' }, // 不存在 ⇒ fail
    { kind: 'envVar', name: 'PATH', contains: 'windows' },
  ] }, world);
  eq(r.checks[0].status, 'pass', 'A5 真通道 tasklist:node.exe 在运行');
  eq(r.checks[1].status, 'pass', 'A5 真通道 tasklist:幻影进程缺席');
  eq(r.checks[2].status, 'pass', 'A5 真通道 reg:HKCU\\Environment 存在');
  eq(r.checks[3].status, 'fail', 'A5 真通道 reg:幻影键不存在 ⇒ fail(absent 是合法观察非通道错误)');
  eq(r.checks[4].status, 'pass', 'A5 真通道 env:PATH 含 windows');
  ok(r.pass === false && r.channelError === false, 'A5 幻影键失败 ⇒ 整体 fail 且无通道错误');

  // 截图通道:结构化结果 + 不抛异常;成功则文件落盘
  const shot = path.join(tmp, 'shot.png');
  try {
    const s = await world.captureScreenshot(shot);
    ok(s.ok === true && existsSync(shot), 'A5 真通道截图:落盘成功');
  } catch (e) {
    ok(false, `A5 真通道截图异常(不允许抛):${e.message}`);
  }
}

// ─── E3. runVerification:证据落盘组合通道(截图引用 + 原始观察文件 + verify.json) ───
{
  const { runVerification } = await import('./verifyCore.mjs');
  const reportDir = path.join(tmp, 'report');
  const marker = path.join(tmp, 'marker.txt');
  writeFileSync(marker, 'W2-3 evidence roundtrip\n', 'utf8');
  const { result, evidence } = await runVerification({
    taskId: 'demo/task-1',
    verify: { checks: [{ kind: 'fileExists', path: marker, contains: 'roundtrip' }] },
    world, reportDir,
    captureScreenshot: false, // 离线自检不强制截图(截图通道在 A5 单测)
  });
  ok(result.pass === true, 'E3 runVerification 判定 pass');
  ok(result.screenshot && result.screenshot.captured === false, 'E3 截图关闭时诚实记录 captured=false');
  ok(exvidenceExists(evidence.files), 'E3 逐谓词原始观察文件落盘');
  ok(existsSync(path.join(evidence.evidenceDir, 'verify.json')), 'E3 verify.json 落盘');
  const saved = JSON.parse(readFileSync(path.join(evidence.evidenceDir, 'verify.json'), 'utf8'));
  ok(saved.checks[0].raw.includes('read ') || saved.checks[0].raw.length > 0, 'E3 落盘 JSON 含原始观察字段');
  ok(evidence.files.every((f) => existsSync(f)), 'E3 证据文件全部存在');
}
function exvidenceExists(files) { return Array.isArray(files) && files.length >= 1; }

// ─── E4. battery.compareWithBaseline:跨版本比例差检验(离线喂假报告;ΠΑΝ-98 同总体) ───
{
  const { compareWithBaseline } = await import('./battery.mjs'); // import 守卫:不触发 main
  const prevPath = path.join(tmp, 'prev-report.json');
  const spec = 'a'.repeat(64);
  writeFileSync(prevPath, JSON.stringify({ schema: 'w2bench-report/1', results: [
    { id: 'alpha', pass: true, taskSpecSha256: spec }, { id: 'beta', pass: false, taskSpecSha256: spec }, { id: 'vanished', pass: true, taskSpecSha256: spec },
  ] }), 'utf8');
  const cur = [
    { id: 'alpha', taskSpecSha256: spec, gate: { verdict: 'deterministic-pass' } },
    { id: 'beta', taskSpecSha256: spec, gate: { verdict: 'deterministic-pass' } }, // ΠΑΝ-98 夹具:共有任务上真实改善
    { id: 'fresh', taskSpecSha256: spec, gate: { verdict: 'deterministic-pass' } }, // 当前新增,无配对对象
  ];
  const cmp = compareWithBaseline(cur, prevPath);
  eq(cmp.baseline.tasks, 2, 'E4 基线仅统计共享任务(alpha/beta;vanished 不入)');
  eq(cmp.baseline.pass, 1, 'E4 基线共享任务通过数=1');
  eq(cmp.current.tasks, 3, 'E4 当前总任务数(总览,不进检验)');
  eq(cmp.current.pass, 3, 'E4 当前 deterministic-pass 总数=3(总览,含 fresh;检验不用此数)');
  eq(cmp.shared.tasks, 2, 'E4 ΠΑΝ-98:共有子集=2(同总体口径,z/McNemar/Wilson/MDER 全用此口径)');
  eq(cmp.shared.currentPass, 2, 'E4 共有子集当前过=2');
  eq(cmp.shared.baselinePass, 1, 'E4 共有子集基线过=1');
  eq(cmp.current.currentOnlyTasks.length, 1, 'E4 当前新增任务单列');
  eq(cmp.current.currentOnlyTasks[0], 'fresh', 'E4 currentOnly=fresh(不进检验,无配对对象)');
  eq(cmp.current.baselineOnlyTasks[0], 'vanished', 'E4 baselineOnly=vanished(退役任务单列)');
  ok(typeof cmp.twoProportionZ.p === 'number' && cmp.twoProportionZ.p >= 0 && cmp.twoProportionZ.p <= 1, 'E4 比例差 p 值 ∈ [0,1]');
  ok(typeof cmp.mcNemar.p === 'number', 'E4 McNemar p 在场');
  eq(cmp.mcNemar.b, 0, 'E4 配对 b=0(旧过新败:无)');
  eq(cmp.mcNemar.c, 1, 'E4 配对 c=1(beta:旧败新过)');
  ok(typeof cmp.verdictHint === 'string' && cmp.verdictHint.length > 0, 'E4 结论提示非空');
  // 手算(ΠΑΝ-98 同总体:共有子集 2/2 vs 1/2):pooled=3/4,z=(1−0.5)/sqrt(0.75·0.25·(1/2+1/2))=0.5/0.4330≈1.1547,p≈0.2482
  // (旧口径 3/3 vs 1/2 会得 z≈1.3693 —— 不同总体相比的伪口径,已被 ΠΑΝ-98 废止)
  near(cmp.twoProportionZ.z, 1.1547, 0.001, 'E4 z 手算值(共有子集口径)');
  near(cmp.twoProportionZ.p, 0.2482, 0.001, 'E4 p 手算值(共有子集口径)');
  eq(cmp.twoProportionZ.p1Hat, 1, 'E4 p1̂=2/2(共有子集,非全量 3/3)');
  eq(cmp.twoProportionZ.p2Hat, 0.5, 'E4 p2̂=1/2');
  // ΝΩ-39:n<20 ⇒ 拒判 verdictHint(诚实降级「样本不足,仅记录」),MDER/Wilson 仍在场
  ok(cmp.verdictHint.includes('样本不足') && cmp.verdictHint.includes('仅记录'), 'E4 n<20 ⇒ verdictHint 诚实降级(拒下显著性结论)');
  eq(cmp.mder.sufficientN, false, 'E4 小 suite 标记功效不足');
  eq(cmp.mder.value, 1, 'E4 n=2 vs 2 ⇒ MDER 夹上限 1(只有全过/全表可见)');
  ok(cmp.wilson && typeof cmp.wilson.current.low === 'number' && typeof cmp.wilson.baseline.low === 'number',
    'E4 对比输出附两侧(共有子集)通过率 Wilson 95% CI');
  eq(cmp.wilson.current.n, 2, 'E4 Wilson CI 的 n 也是共有子集口径');
  // n≥20(26 vs 26 全共有):恢复判定通道,MDER=0.3885 在场
  const big = Array.from({ length: 26 }, (_, i) => ({ id: 't' + i, pass: i < 20, taskSpecSha256: spec }));
  const bigPath = path.join(tmp, 'prev-big.json');
  writeFileSync(bigPath, JSON.stringify({ results: big }));
  const curBig = big.map((t) => ({ id: t.id, taskSpecSha256: spec, gate: { verdict: t.pass ? 'deterministic-pass' : 'flaky' } }));
  const cmp2 = compareWithBaseline(curBig, bigPath);
  eq(cmp2.mder.sufficientN, true, 'E4 26 vs 26 ⇒ 样本充足,不拒判');
  eq(cmp2.shared.tasks, 26, 'E4 全共有 ⇒ shared=26');
  eq(cmp2.current.currentOnlyTasks.length, 0, 'E4 无新增任务 ⇒ currentOnly 空');
  near(cmp2.mder.value, 0.3885, 1e-9, 'E4 MDER(26,26) 在对比报告在场');
  ok(!cmp2.verdictHint.includes('样本不足'), 'E4 样本充足时无降级话术');
  ok(cmp2.verdictHint.includes('MDER=0.3885'), 'E4 充足时 verdictHint 亦附 MDER(差异<MDER 时「不显著」与「功效不足」不可区分)');
  // ΠΑΝ-98 边界:两版本无共有任务 ⇒ 一切比例检验诚显拒绝,不造数
  const disjointPath = path.join(tmp, 'prev-disjoint.json');
  writeFileSync(disjointPath, JSON.stringify({ results: [{ id: 'old1', pass: true, taskSpecSha256: spec }] }));
  const cmp3 = compareWithBaseline([{ id: 'new1', taskSpecSha256: spec, gate: { verdict: 'deterministic-pass' } }], disjointPath);
  eq(cmp3.twoProportionZ, null, 'E4 无共有任务 ⇒ z 检验不适用(返回 null 不造数)');
  eq(cmp3.mcNemar, null, 'E4 无共有任务 ⇒ McNemar 不适用');
  ok(cmp3.verdictHint.includes('无共有任务'), 'E4 无共有任务 ⇒ 拒判话术');
}

// ─── E5. ΠΑΝ-99:E2 盲区显性化(capUnverifiableVerdict / buildE2Coverage 纯函数) ───
{
  const { capUnverifiableVerdict, buildE2Coverage } = await import('./battery.mjs');
  const detPass = { schema: 'w2bench-gate-verdict/1', verdict: 'deterministic-pass', flavor: 'zero-failure', runs: 5, passes: 5, failures: 0, pHat: 1, ci: { low: 0.5655, high: 1 } };
  const detFail = { ...detPass, verdict: 'deterministic-fail', flavor: null, runs: 3, passes: 0, failures: 3, pHat: 0 };
  const withVerify = { id: 'v1', verify: { checks: [{ kind: 'dirExists', path: 'C:\\x' }] } };
  const noVerify = { id: 'u1', verifyAbsentReason: '内存态,谓词域不可达' };
  eq(capUnverifiableVerdict(detPass, withVerify), detPass, 'E5 有 verify 块 ⇒ 判定原样(不降格)');
  eq(capUnverifiableVerdict(detPass, noVerify).verdict, 'self-reported-pass', 'E5 无 verify ⇒ deterministic-pass 降格 self-reported-pass');
  eq(capUnverifiableVerdict(detPass, noVerify).downgradedFrom, 'deterministic-pass', 'E5 降格留痕 downgradedFrom');
  eq(capUnverifiableVerdict(detFail, noVerify).verdict, 'self-reported-fail', 'E5 无 verify ⇒ deterministic-fail 降格 self-reported-fail(保守方向,命名诚实)');
  eq(capUnverifiableVerdict(detFail, noVerify).failures, 3, 'E5 降格不改动统计字段');
  eq(capUnverifiableVerdict({ ...detPass, verdict: 'flaky', flavor: 'high-rate' }, noVerify).verdict, 'flaky', 'E5 flaky 不降格');
  eq(capUnverifiableVerdict(detPass, noVerify).e2Absent, true, 'E5 降格对象附 e2Absent=true');
  const cov = buildE2Coverage([withVerify, noVerify, { id: 'u2' }]);
  eq(cov.schema, 'w2bench-e2-coverage/1', 'E5 e2Coverage schema');
  eq(cov.tasksTotal, 3, 'E5 总数=3');
  eq(cov.verified.count, 1, 'E5 有核查=1');
  eq(cov.unverifiable.count, 2, 'E5 unverifiable=2');
  eq(cov.unverifiable.tasks[0].reason, '内存态,谓词域不可达', 'E5 已登记缺因透传');
  eq(cov.unverifiable.tasks[1].reason, null, 'E5 未登记缺因 ⇒ null(如实,不编造)');
  near(cov.coverage, 1 / 3, 1e-4, 'E5 coverage=1/3');
}

// ─── F. ΝΩ-39:bench_gate glob 白名单扩容与计数类硬门接线(纯函数区,离线) ───
{
  const gate = await import(new URL('../scripts/bench_gate.mjs', import.meta.url).href);
  const wl = gate.BENCH_WHITELIST;
  ok(Array.isArray(wl) && wl.includes('test/w5*.bench.ts'), 'F 白名单保留原 w5 glob(零回归)');
  for (const f of [
    'test/jointCalibration.bench.ts', 'test/ablation.bench.ts', 'test/paramAblation.bench.ts',
    'test/calibration.bench.ts', 'test/organAblation.bench.ts', 'test/fovea.ab.bench.ts',
  ]) {
    ok(wl.includes(f), `F 白名单含确定性 bench ${f}`);
  }
  ok(wl.every((f) => !/realMachine|largeScale/.test(f)), 'F 真机类(realMachine*/largeScale*)排除并注释');
  ok(wl.every((f) => !f.includes('autonomy.closedloop')), 'F 当前红的 closedloop 不入册(基线必须全绿才可信)');
  ok(gate.BENCH_ARGS.includes('--test-skip-pattern') && gate.BENCH_ARGS.includes('真机复测'),
    'F jointCalibration 真机子测经 skip-pattern 整体剔除(SKIP 按未通过计,会卡死 --update)');
  ok(gate.BENCH_ARGS.includes('--test-reporter') && gate.BENCH_ARGS.includes('tap'),
    'F TAP 报告器显式钉死(node 23+ 管道默认 spec 记号,parseTap 会解析得 0 个测试)');
  ok(JSON.stringify(gate.BENCH_ARGS.slice(-wl.length)) === JSON.stringify(wl), 'F BENCH_ARGS = 公共旗标 + 剔除模式 + 白名单(白名单居尾)');
  // 计数类硬门:纯函数缺省保持旧口径(test/w7gate.test.ts 门h 锁定),开即升硬
  const mk = (v, dur = 1) => ({ name: 'A', ok: true, durationMs: dur, metrics: { m: { value: v, unit: 'plain' } } });
  const base = { tests: [mk(100)] };
  const soft = gate.compareBenchmarks(base, { tests: [mk(115.1)] });
  eq(soft.hardRed, false, 'F 纯函数缺省:计数漂移仅告警(w7gate 门h 锁定的历史口径,零回归)');
  eq(soft.warnFindings.length, 1, 'F 缺省落 warnFindings(kind=metric-drift)');
  const hard = gate.compareBenchmarks(base, { tests: [mk(115.1)] }, { countDriftHard: true });
  eq(hard.hardRed, true, 'F countDriftHard=true ⇒ ±15% 确定性计数漂移升硬门(ΝΩ-39 缺省,经 CLI 接线)');
  ok(hard.hardFindings.some((f) => f.kind === 'metric-drift'), 'F 升硬后 kind 保持 metric-drift(取证口径不变)');
  eq(hard.warnFindings.length, 0, 'F 升硬后不再重复落告警');
  eq(gate.compareBenchmarks(base, { tests: [mk(100)] }, { countDriftHard: true }).hardRed, false, 'F 无漂移时硬门绿(不误红)');
  const durDrift = gate.compareBenchmarks(
    { tests: [mk(100, 100)] },
    { tests: [mk(100, 200)] },
    { countDriftHard: true },
  );
  eq(durDrift.hardRed, false, 'F 时间类 duration 漂移永不升硬(volatile 恒仅告警)');
  eq(durDrift.warnFindings.length, 1, 'F 时间类漂移仍落告警');
}

// ─── 收尾 ───
rmSync(tmp, { recursive: true, force: true });
console.log(`\n# W2-3 自检结果: ${passed.length} 断言通过, ${failures.length} 失败`);
if (failures.length > 0) {
  console.error('失败清单:\n  - ' + failures.join('\n  - '));
  process.exit(1);
}
console.log('# OK — E2 契约核查器 + E3 SPRT 回归门离线自检通过(exit 0)');
process.exit(0);
