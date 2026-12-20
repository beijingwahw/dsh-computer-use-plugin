// test/w2bench.test.ts
// W2-3(bench 可信度包)回归:E2 契约核查器 + E3 方差感知 SPRT 回归门的可判核心。
// bench/ 是纯 Node .mjs 工作台(不经 TS 测试器的 strip-types 通道也能独立自检
// —— 见 bench/verify.selftest.mjs);此处以非字面量动态 import 挂载同一批模块,
// 使核心逻辑同时受 node:test 全量回归保护(说明符非字面量 ⇒ tsc 不做 .mjs 解析,
// tsconfig 无 allowJs 也能 typecheck 干净 —— 这是刻意的加载策略,不是绕过测试)。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';

// 非字面量说明符:tsc 对 any 收声,运行时由 Node ESM 原生解析 bench/*.mjs
const load = (p: string): Promise<any> => import(p);
const benchUrl = (f: string): string => new URL(`../bench/${f}`, import.meta.url).href;

const verifyCore = await load(benchUrl('verifyCore.mjs'));
const sprtCore = await load(benchUrl('sprtCore.mjs'));
const battery = await load(benchUrl('battery.mjs')); // ΠΑΝ-98/99:compareWithBaseline / capUnverifiableVerdict / buildE2Coverage(import 守卫:不触发 main)

const tmp = mkdtempSync(path.join(tmpdir(), 'w2bench-test-'));
test.after(() => rmSync(tmp, { recursive: true, force: true }));
const SPEC_A = 'a'.repeat(64);
const SPEC_B = 'b'.repeat(64);
const SPEC_C = 'c'.repeat(64);

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function packageContentTypes(entries: Array<[string, string]>): string | null {
  const roleTypes: Record<string, string> = {
    workbook: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
    document: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    presentation: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
    worksheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
    sst: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml',
    sld: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
  };
  const overrides = entries.filter(([name]) => name.endsWith('.xml')).map(([name, xml]) => {
    const root = /<(?:[A-Za-z_][\w.-]*:)?(workbook|document|presentation|worksheet|sst|sld)(?=[\s>])/.exec(xml)?.[1];
    return `<Override PartName="/${name}" ContentType="${root ? roleTypes[root] : 'application/xml'}"/>`;
  }).join('');
  return `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>${overrides}</Types>`;
}
function zipFixture(entries: Array<[string, string]>, deflated = false, includeContentTypes = true): Buffer {
  const generated = includeContentTypes && !entries.some(([name]) => name === '[Content_Types].xml') ? packageContentTypes(entries) : null;
  const fixtureEntries: Array<[string, string]> = generated === null ? entries : [['[Content_Types].xml', generated], ...entries];
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of fixtureEntries) {
    const rawName = Buffer.from(name, 'utf8');
    const plain = Buffer.from(text, 'utf8');
    const data = deflated ? deflateRawSync(plain) : plain;
    const method = deflated ? 8 : 0;
    const crc = crc32(plain);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(rawName.length, 26);
    locals.push(local, rawName, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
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
  end.writeUInt16LE(fixtureEntries.length, 8);
  end.writeUInt16LE(fixtureEntries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
function xlsxEntries(strict = false): Array<[string, string]> {
  const entries: Array<[string, string]> = [
    ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ['xl/workbook.xml', '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rIdStrings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>'],
    ['xl/sharedStrings.xml', '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Budget total</t></si><si><t>144</t></si><si><r><t>Rich </t></r><r><t>label</t></r></si><si><t>GHOST-UNUSED</t></si></sst>'],
    ['xl/worksheets/sheet1.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>144</v></c><c r="C1" t="inlineStr"><is><t>inline &amp; value</t></is></c></row></sheetData></worksheet>'],
    ['xl/worksheets/sheet2.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c r="A1" t="s"><v>2</v></c></row></sheetData></worksheet>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
  ];
  entries[0][1] = packageContentTypes(entries.slice(1))!;
  if (!strict) return entries;
  return entries.map(([name, xml]) => [name, xml
    .replaceAll('http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'http://purl.oclc.org/ooxml/spreadsheetml/main')
    .replaceAll('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships')]);
}

function docxEntries(documentXml: string, strict = false): Array<[string, string]> {
  const entries: Array<[string, string]> = [
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', documentXml],
  ];
  if (!strict) return entries;
  return entries.map(([name, xml]) => [name, xml
    .replaceAll('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main')
    .replaceAll('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships')]);
}

// ─── E2:谓词真假表(mock world 确定性事实源) ───

test('W2-3 E2a: mock 进程/窗口/注册表谓词真例全过', async () => {
  const mock = verifyCore.createMockWorld({
    listProcesses: async () => ({ ok: true, items: [{ name: 'notepad.exe', pid: 7 }], raw: 'mock' }),
    listWindowTitles: async () => ({ ok: true, titles: ['无标题 - 记事本'], raw: 'mock' }),
    queryRegistry: async (_h: string, key: string) => ({ ok: true, exists: key === 'K\\Present', hasValue: true, data: '42', type: 'REG_SZ', raw: 'mock' }),
    env: async (n: string) => ({ ok: true, value: n === 'W2V' ? 'abc' : undefined, raw: 'mock' }),
  });
  const r = await verifyCore.evaluateVerify({ checks: [
    { kind: 'processRunning', name: 'NOTEPAD.exe' },        // 大小写不敏感
    { kind: 'windowExists', titleRegex: '记事本' },
    { kind: 'registryValue', key: 'K\\Present', value: 'V', equals: '42' },
    { kind: 'envVar', name: 'W2V', equals: 'abc' },
    { kind: 'not', check: { kind: 'processRunning', name: 'mspaint.exe' } },
  ] }, mock);
  assert.equal(r.pass, true);
  assert.equal(r.channelError, false);
  assert.equal(r.channel, 'independent-local'); // 核查通道标识:不经 agent、不信自报
});

test('W2-3 E2b: mock 假例全挂(谓词否定方向)', async () => {
  const mock = verifyCore.createMockWorld({
    listProcesses: async () => ({ ok: true, items: [], raw: 'mock' }),
    listWindowTitles: async () => ({ ok: true, titles: ['X'], raw: 'mock' }),
  });
  const r = await verifyCore.evaluateVerify({ checks: [
    { kind: 'processRunning', name: 'notepad.exe' },
    { kind: 'windowExists', titleRegex: '记事本' },
  ] }, mock);
  assert.equal(r.pass, false);
  assert.equal(r.counts.fail, 2);
});

test('W2-3 E2c: 文件谓词真通道(fs)+ 哈希/内容/尺寸', async () => {
  const world = verifyCore.createWindowsWorld();
  const f = path.join(tmp, 'probe.txt');
  const body = 'W2-3 marker-ALPHA\n';
  writeFileSync(f, body, 'utf8');
  const sha = createHash('sha256').update(readFileSync(f)).digest('hex');
  const good = await verifyCore.evaluateVerify({ checks: [
    { kind: 'fileExists', path: f, contains: 'marker-alpha', sha256: sha, minBytes: 1 },
    { kind: 'fileAbsent', path: path.join(tmp, 'ghost.txt') },
    { kind: 'dirExists', path: tmp },
  ] }, world);
  assert.equal(good.pass, true);
  const bad = await verifyCore.evaluateVerify({ checks: [
    { kind: 'fileExists', path: f, sha256: '00' },
    { kind: 'fileAbsent', path: f },
  ] }, world);
  assert.equal(bad.pass, false);
  assert.equal(bad.counts.fail, 2);
});

test('E2 Office: OOXML text is judged from document structure, not compressed bytes', async () => {
  const world = verifyCore.createWindowsWorld();
  const xlsx = path.join(tmp, 'office.xlsx');
  writeFileSync(xlsx, zipFixture(xlsxEntries(), true));
  const raw = await verifyCore.evaluateCheck({ kind: 'fileExists', path: xlsx, contains: 'Budget total' }, world);
  assert.equal(raw.status, 'fail', 'raw-byte contains reproduces the compressed-container false negative');
  const structured = await verifyCore.evaluateVerify({ checks: [
    { kind: 'officeTextContains', path: xlsx, contains: 'budget TOTAL' },
    { kind: 'officeTextContains', path: xlsx, contains: 'inline & value' },
    { kind: 'officeTextContains', path: xlsx, contains: 'Rich label', sheet: 'Notes' },
    { kind: 'officeTextContains', path: xlsx, contains: '144', entry: 'xl/worksheets/sheet1.xml' },
  ] }, world);
  assert.equal(structured.pass, true, JSON.stringify(structured.checks));
  assert.equal(structured.channelError, false);
  assert.match(structured.checks[0].raw, /xl\/worksheets\/sheet1\.xml/);
  assert.match(structured.checks[0].raw, /Budget total/);
});

test('E2 Office: absent, unused and wrong-sheet cell text cannot become false positives', async () => {
  const world = verifyCore.createWindowsWorld();
  const xlsx = path.join(tmp, 'office-unused.xlsx');
  writeFileSync(xlsx, zipFixture(xlsxEntries()));
  for (const check of [
    { kind: 'officeTextContains', path: xlsx, contains: 'GHOST-UNUSED' },
    { kind: 'officeTextContains', path: xlsx, contains: 'Rich label', sheet: 'Data' },
    { kind: 'officeTextContains', path: xlsx, contains: 'anything', sheet: 'Missing' },
    { kind: 'officeTextContains', path: xlsx, contains: 'anything', entry: 'xl/worksheets/missing.xml' },
  ]) {
    const r = await verifyCore.evaluateCheck(check, world);
    assert.equal(r.status, 'fail', JSON.stringify(check));
  }
});

test('E2 Office: unselected media is not inflated and self-closing cells stay well-defined', async () => {
  const world = verifyCore.createWindowsWorld();
  const lazy = path.join(tmp, 'office-lazy.xlsx');
  const packageBytes = zipFixture([...xlsxEntries(), ['xl/media/unused.bin', 'unselected media payload']], true);
  const eocd = packageBytes.length - 22;
  let centralHeader = packageBytes.readUInt32LE(eocd + 16);
  const entryCount = packageBytes.readUInt16LE(eocd + 10);
  for (let i = 0; i < entryCount; i++) {
    assert.equal(packageBytes.readUInt32LE(centralHeader), 0x02014b50);
    const nameLength = packageBytes.readUInt16LE(centralHeader + 28);
    const name = packageBytes.subarray(centralHeader + 46, centralHeader + 46 + nameLength).toString('utf8');
    if (name === 'xl/media/unused.bin') break;
    centralHeader += 46 + nameLength + packageBytes.readUInt16LE(centralHeader + 30) + packageBytes.readUInt16LE(centralHeader + 32);
  }
  packageBytes.writeUInt32LE(packageBytes.readUInt32LE(centralHeader + 16) ^ 0xffffffff, centralHeader + 16);
  writeFileSync(lazy, packageBytes);
  const lazyResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: lazy, contains: 'Budget total' }, world);
  assert.equal(lazyResult.status, 'pass', 'a corrupt unselected image must not be inflated or veto text inspection');

  const emptyCells = path.join(tmp, 'office-empty-cells.xlsx');
  const entries = xlsxEntries();
  entries[4][1] = entries[4][1].replace('<c r="B1"><v>144</v></c>', '<c r="B1"><v/></c><c r="D1"><v>7</v></c>');
  writeFileSync(emptyCells, zipFixture(entries));
  const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: emptyCells, contains: '7' }, world);
  assert.equal(result.status, 'pass', JSON.stringify(result));
});

test('E2 Office: DOCX paragraphs and PPTX slide runs preserve logical text', async () => {
  const world = verifyCore.createWindowsWorld();
  const docx = path.join(tmp, 'office.docx');
  writeFileSync(docx, zipFixture(docxEntries('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello </w:t></w:r><w:r><w:t>Office</w:t></w:r></w:p><w:p><w:r><w:t>A &amp; B</w:t></w:r></w:p></w:body></w:document>'), true));
  const pptx = path.join(tmp, 'office.pptx');
  writeFileSync(pptx, zipFixture([
    ['ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide10.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
    ['ppt/slides/slide10.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>Final</a:t></a:r><a:r><a:t> slide</a:t></a:r></a:p></p:sld>'],
    ['ppt/slides/slide2.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>Launch ready</a:t></a:r></a:p></p:sld>'],
  ]));
  const r = await verifyCore.evaluateVerify({ checks: [
    { kind: 'officeTextContains', path: docx, contains: 'Hello Office' },
    { kind: 'officeTextContains', path: docx, contains: 'A & B' },
    { kind: 'officeTextContains', path: pptx, contains: 'Final slide' },
    { kind: 'officeTextContains', path: pptx, contains: 'Launch ready', entry: 'ppt/slides/slide2.xml' },
  ] }, world);
  assert.equal(r.pass, true, JSON.stringify(r.checks));
});

test('E2 Office: default selection follows package relationships and rejects wrong namespaces', async () => {
  const world = verifyCore.createWindowsWorld();
  const orphanXlsx = path.join(tmp, 'office-orphan.xlsx');
  writeFileSync(orphanXlsx, zipFixture([
    ...xlsxEntries(),
    ['xl/worksheets/sheet99.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c t="inlineStr"><is><t>GHOST-ORPHAN-SHEET</t></is></c></row></sheetData></worksheet>'],
  ], true));
  const orphanSheet = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: orphanXlsx, contains: 'GHOST-ORPHAN-SHEET' }, world);
  assert.equal(orphanSheet.status, 'fail');
  const explicitOrphanSheet = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: orphanXlsx, contains: 'GHOST-ORPHAN-SHEET', entry: 'xl/worksheets/sheet99.xml' }, world);
  assert.equal(explicitOrphanSheet.status, 'fail');

  const wrongNamespace = path.join(tmp, 'office-wrong-namespace.xlsx');
  const wrongEntries = xlsxEntries();
  wrongEntries[4][1] = wrongEntries[4][1].replace('</sheetData>', '<row><x:c xmlns:x="urn:not-spreadsheetml" t="inlineStr"><x:is><x:t>GHOST-WRONG-NS</x:t></x:is></x:c></row></sheetData>');
  writeFileSync(wrongNamespace, zipFixture(wrongEntries));
  const wrongNs = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: wrongNamespace, contains: 'GHOST-WRONG-NS' }, world);
  assert.equal(wrongNs.status, 'fail');

  const orphanPptx = path.join(tmp, 'office-orphan.pptx');
  writeFileSync(orphanPptx, zipFixture([
    ['ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
    ['ppt/slides/slide1.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>Visible slide</a:t></a:r></a:p></p:sld>'],
    ['ppt/slides/slide99.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>GHOST-ORPHAN-SLIDE</a:t></a:r></a:p></p:sld>'],
  ], true));
  const orphanSlide = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: orphanPptx, contains: 'GHOST-ORPHAN-SLIDE' }, world);
  assert.equal(orphanSlide.status, 'fail');
  const explicitOrphanSlide = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: orphanPptx, contains: 'GHOST-ORPHAN-SLIDE', entry: 'ppt/slides/slide99.xml' }, world);
  assert.equal(explicitOrphanSlide.status, 'fail');
  const visible = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: orphanPptx, contains: 'Visible slide' }, world);
  assert.equal(visible.status, 'pass', JSON.stringify(visible));
});

test('E2 Office: package roots, relationship types and parents constrain reachable parts', async () => {
  const world = verifyCore.createWindowsWorld();
  const packages: Array<{ extension: string; entries: Array<[string, string]> }> = [
    { extension: '.xlsx', entries: xlsxEntries() },
    { extension: '.pptx', entries: [
      ['ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'],
      ['ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'],
      ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
      ['ppt/slides/slide1.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>Reachable slide</a:t></a:r></a:p></p:sld>'],
    ] },
  ];
  for (const { extension, entries } of packages) {
    const root = entries.find(([name]) => name === '_rels/.rels')!;
    const missingRoot = path.join(tmp, `office-no-package-root${extension}`);
    writeFileSync(missingRoot, zipFixture(entries.filter(([name]) => name !== '_rels/.rels')));
    const missing = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: missingRoot, contains: 'Reachable' }, world);
    assert.equal(missing.status, 'error', JSON.stringify(missing));

    const wrongRoot = path.join(tmp, `office-wrong-package-root${extension}`);
    writeFileSync(wrongRoot, zipFixture(entries.map(([name, xml]) => [name, name === root[0] ? xml.replace('/officeDocument', '/notOfficeDocument') : xml])));
    const wrong = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: wrongRoot, contains: 'Reachable' }, world);
    assert.equal(wrong.status, 'error', JSON.stringify(wrong));
  }

  const wrongSheetType = path.join(tmp, 'office-wrong-sheet-type.xlsx');
  const wrongSheetEntries = xlsxEntries();
  wrongSheetEntries[2][1] = wrongSheetEntries[2][1].replaceAll('/worksheet', '/notWorksheet');
  writeFileSync(wrongSheetType, zipFixture(wrongSheetEntries));
  const wrongSheet = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: wrongSheetType, contains: 'Budget total' }, world);
  assert.equal(wrongSheet.status, 'error', JSON.stringify(wrongSheet));

  const nestedRelationship = path.join(tmp, 'office-nested-relationship.xlsx');
  const nestedEntries = xlsxEntries();
  nestedEntries[2][1] = nestedEntries[2][1].replace('<Relationship ', '<Wrapper><Relationship ').replace('</Relationships>', '</Relationship></Wrapper></Relationships>');
  writeFileSync(nestedRelationship, zipFixture(nestedEntries));
  const nested = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: nestedRelationship, contains: 'Budget total' }, world);
  assert.equal(nested.status, 'error', JSON.stringify(nested));

  const relocated = path.join(tmp, 'office-relocated.xlsx');
  const relocatedEntries = xlsxEntries().map<[string, string]>(([name, xml]) => [name.replace(/^xl\//, 'custom/book/'), xml.replace('Target="xl/workbook.xml"', 'Target="custom/book/workbook.xml"')]);
  relocatedEntries[0][1] = packageContentTypes(relocatedEntries.slice(1))!;
  writeFileSync(relocated, zipFixture(relocatedEntries, true));
  const relocatedResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: relocated, contains: 'Budget total' }, world);
  assert.equal(relocatedResult.status, 'pass', JSON.stringify(relocatedResult));
});

test('E2 Office: relationship targets may cross owner directories and resolve from the package root', async () => {
  const world = verifyCore.createWindowsWorld();
  const relocated = path.join(tmp, 'office-cross-directory.xlsx');
  const relocatedEntries = xlsxEntries().map<[string, string]>(([name, xml]) => [
    name.replace(/^xl\/worksheets\//, 'sheets/').replace('xl/sharedStrings.xml', 'strings/sharedStrings.xml'),
    xml.replaceAll('Target="worksheets/', 'Target="../sheets/').replace('Target="sharedStrings.xml"', 'Target="../strings/sharedStrings.xml"'),
  ]);
  relocatedEntries[0][1] = packageContentTypes(relocatedEntries.slice(1))!;
  writeFileSync(relocated, zipFixture(relocatedEntries, true));
  const crossDirectory = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: relocated, contains: 'Budget total' }, world);
  assert.equal(crossDirectory.status, 'pass', JSON.stringify(crossDirectory));

  const rootMain = path.join(tmp, 'office-root-main.xlsx');
  const rootEntries = xlsxEntries().map<[string, string]>(([name, xml]) => [
    name.replace('xl/workbook.xml', 'workbook.xml').replace('xl/_rels/workbook.xml.rels', '_rels/workbook.xml.rels')
      .replace(/^xl\/worksheets\//, '').replace('xl/sharedStrings.xml', 'sharedStrings.xml'),
    xml.replace('Target="xl/workbook.xml"', 'Target="workbook.xml"').replaceAll('Target="worksheets/', 'Target="')
      .replace('Target="sharedStrings.xml"', 'Target="sharedStrings.xml"'),
  ]);
  rootEntries[0][1] = packageContentTypes(rootEntries.slice(1))!;
  writeFileSync(rootMain, zipFixture(rootEntries, true));
  const sameDirectory = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: rootMain, contains: 'Budget total' }, world);
  assert.equal(sameDirectory.status, 'pass', JSON.stringify(sameDirectory));
});

test('E2 Office: workbook sheets, presentation slide ids and worksheet cells require their schema parents', async () => {
  const world = verifyCore.createWindowsWorld();
  const ghostWorksheet = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c r="A1" t="inlineStr"><is><t>REAL-CELL</t></is></c></row></sheetData><extLst><ext><c r="X1" t="inlineStr"><is><t>GHOST-CELL</t></is></c></ext></extLst></worksheet>';
  const ghostXlsx = path.join(tmp, 'office-ghost-cell.xlsx');
  const ghostEntries = xlsxEntries();
  ghostEntries[1][1] = ghostEntries[1][1].replace('</sheets>', '</sheets><extLst><ext><sheet name="GhostExt" sheetId="4" r:id="rIdGhost"/></ext></extLst>');
  ghostEntries[2][1] = ghostEntries[2][1].replace('</Relationships>', '<Relationship Id="rIdGhost" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet99.xml"/></Relationships>');
  ghostEntries[4][1] = ghostWorksheet;
  ghostEntries.push(['xl/worksheets/sheet99.xml', ghostWorksheet.replace('REAL-CELL', 'GHOST-SHEET')]);
  ghostEntries[0][1] = packageContentTypes(ghostEntries.slice(1))!;
  writeFileSync(ghostXlsx, zipFixture(ghostEntries, true));
  for (const check of [
    { kind: 'officeTextContains', path: ghostXlsx, contains: 'GHOST-CELL' },
    { kind: 'officeTextContains', path: ghostXlsx, contains: 'GHOST-SHEET' },
    { kind: 'officeTextContains', path: ghostXlsx, contains: 'GHOST-SHEET', sheet: 'GhostExt' },
    { kind: 'officeTextContains', path: ghostXlsx, contains: 'GHOST-SHEET', entry: 'xl/worksheets/sheet99.xml' },
  ]) {
    const result = await verifyCore.evaluateCheck(check, world);
    assert.equal(result.status, 'fail', JSON.stringify(check));
  }
  const realCell = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: ghostXlsx, contains: 'REAL-CELL' }, world);
  assert.equal(realCell.status, 'pass', JSON.stringify(realCell));

  const ghostPptx = path.join(tmp, 'office-ghost-slide-id.pptx');
  writeFileSync(ghostPptx, zipFixture([
    ['ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:extLst><p:ext><p:sldId id="257" r:id="rIdGhost"/></p:ext></p:extLst></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rIdGhost" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide99.xml"/></Relationships>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
    ['ppt/slides/slide1.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>REAL-SLIDE</a:t></a:r></a:p></p:sld>'],
    ['ppt/slides/slide99.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>GHOST-SLIDE</a:t></a:r></a:p></p:sld>'],
  ], true));
  const ghostSlide = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: ghostPptx, contains: 'GHOST-SLIDE' }, world);
  assert.equal(ghostSlide.status, 'fail', JSON.stringify(ghostSlide));
  const explicitGhostSlide = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: ghostPptx, contains: 'GHOST-SLIDE', entry: 'ppt/slides/slide99.xml' }, world);
  assert.equal(explicitGhostSlide.status, 'fail', JSON.stringify(explicitGhostSlide));
  const realSlide = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: ghostPptx, contains: 'REAL-SLIDE' }, world);
  assert.equal(realSlide.status, 'pass', JSON.stringify(realSlide));
});

test('E2 Office: XML attributes require separators and MCE namespace lists are token-bounded', async () => {
  const world = verifyCore.createWindowsWorld();
  const invalidAttrs = path.join(tmp, 'office-attribute-separator.docx');
  writeFileSync(invalidAttrs, zipFixture(docxEntries('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t a="1"b="2">HIT</w:t></w:r></w:p></w:body></w:document>'), true));
  const malformed = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: invalidAttrs, contains: 'HIT' }, world);
  assert.equal(malformed.status, 'error', JSON.stringify(malformed));

  const excessiveTokens = path.join(tmp, 'office-mce-token-limit.docx');
  const ignorable = 'mc '.repeat(200_000);
  const document = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="${ignorable}"><w:body><w:p><w:r><w:t>HIT</w:t></w:r></w:p></w:body></w:document>`;
  writeFileSync(excessiveTokens, zipFixture(docxEntries(document), true));
  const bounded = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: excessiveTokens, contains: 'HIT' }, world);
  assert.equal(bounded.status, 'error', JSON.stringify(bounded));
});

test('E2 Office: markup-compatible roots and uncertain branches are fail-closed', async () => {
  const world = verifyCore.createWindowsWorld();
  const documentXml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body><mc:AlternateContent><mc:Choice><w:p><w:r><w:t>Visible choice</w:t></w:r></w:p></mc:Choice><mc:Fallback><w:p><w:r><w:t>GHOST-FALLBACK</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent></w:body></w:document>';
  const docx = path.join(tmp, 'office-mce.docx');
  writeFileSync(docx, zipFixture(docxEntries(documentXml), true));
  const visible = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: docx, contains: 'Visible choice' }, world);
  assert.equal(visible.status, 'pass', JSON.stringify(visible));
  const fallback = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: docx, contains: 'GHOST-FALLBACK' }, world);
  assert.equal(fallback.status, 'fail', JSON.stringify(fallback));

  const uncertainXml = documentXml.replace('<mc:Choice>', '<mc:Choice Requires="w14">').replace('Visible choice', 'GHOST-REQUIRES');
  const uncertain = path.join(tmp, 'office-mce-uncertain.docx');
  writeFileSync(uncertain, zipFixture(docxEntries(uncertainXml), true));
  const uncertainResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: uncertain, contains: 'GHOST-FALLBACK' }, world);
  assert.equal(uncertainResult.status, 'error', 'unknown Requires cannot prove which branch Office renders');

  const noFallback = path.join(tmp, 'office-mce-no-fallback.docx');
  writeFileSync(noFallback, zipFixture(docxEntries(documentXml.replace(/<mc:Fallback>[\s\S]*<\/mc:Fallback>/, '').replace('<mc:Choice>', '<mc:Choice Requires="w14">')), true));
  const noFallbackResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: noFallback, contains: 'Visible choice' }, world);
  assert.equal(noFallbackResult.status, 'error', 'fully suppressed content is not an empty successful observation');

  const wrappedRoot = path.join(tmp, 'office-mce-root.docx');
  const root = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>HIT</w:t></w:r></w:p></w:body></w:document>';
  const wrapped = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice>${root}</mc:Choice></mc:AlternateContent>`;
  writeFileSync(wrappedRoot, zipFixture(docxEntries(wrapped), true));
  const wrappedResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: wrappedRoot, contains: 'HIT' }, world);
  assert.equal(wrappedResult.status, 'error', 'the XML root itself must be the Office document root');
});

test('E2 Office: markup-compatible branch ordering and nesting remain deterministic', async () => {
  const world = verifyCore.createWindowsWorld();
  const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const document = (body: string) => `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>${body}</w:body></w:document>`;
  const judge = async (name: string, body: string, contains: string) => {
    const file = path.join(tmp, `office-mce-${name}.docx`);
    writeFileSync(file, zipFixture(docxEntries(document(body))));
    return verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains }, world);
  };

  const selectedFirst = await judge('selected-first', `<mc:AlternateContent><mc:Choice>${p('First choice')}</mc:Choice><mc:Choice Requires="w14" xmlns:w14="urn:office:supported">${p('GHOST-LATER')}</mc:Choice><mc:Fallback>${p('GHOST-FALLBACK')}</mc:Fallback></mc:AlternateContent>`, 'First choice');
  assert.equal(selectedFirst.status, 'pass', JSON.stringify(selectedFirst));
  const suppressed = await judge('selected-first', `<mc:AlternateContent><mc:Choice>${p('First choice')}</mc:Choice><mc:Choice Requires="w14" xmlns:w14="urn:office:supported">${p('GHOST-LATER')}</mc:Choice><mc:Fallback>${p('GHOST-FALLBACK')}</mc:Fallback></mc:AlternateContent>`, 'GHOST-LATER');
  assert.equal(suppressed.status, 'fail', JSON.stringify(suppressed));

  const unknownFirst = await judge('unknown-first', `<mc:AlternateContent><mc:Choice Requires="w14">${p('GHOST-UNKNOWN')}</mc:Choice><mc:Choice>${p('Later choice')}</mc:Choice><mc:Fallback>${p('GHOST-FALLBACK')}</mc:Fallback></mc:AlternateContent>`, 'Later choice');
  assert.equal(unknownFirst.status, 'error', 'an earlier unknown Requires may win before an unconditional Choice');

  const nested = await judge('nested', `<mc:AlternateContent><mc:Choice><mc:AlternateContent><mc:Choice>${p('Nested visible')}</mc:Choice><mc:Fallback>${p('GHOST-NESTED')}</mc:Fallback></mc:AlternateContent></mc:Choice><mc:Fallback>${p('GHOST-OUTER')}</mc:Fallback></mc:AlternateContent>`, 'Nested visible');
  assert.equal(nested.status, 'pass', JSON.stringify(nested));

  for (const [name, body] of [
    ['fallback-only', `<mc:AlternateContent><mc:Fallback>${p('Fallback')}</mc:Fallback></mc:AlternateContent>`],
    ['choice-after-fallback', `<mc:AlternateContent><mc:Choice>${p('Visible')}</mc:Choice><mc:Fallback>${p('Fallback')}</mc:Fallback><mc:Choice>${p('Late')}</mc:Choice></mc:AlternateContent>`],
    ['indirect-choice', `<mc:AlternateContent><w:p><mc:Choice>${p('Indirect')}</mc:Choice></w:p></mc:AlternateContent>`],
    ['branch-external-text', `<mc:AlternateContent>${p('GHOST-EXTERNAL')}<mc:Choice>${p('Visible')}</mc:Choice></mc:AlternateContent>`],
  ] as const) {
    const result = await judge(name, body, 'Visible');
    assert.equal(result.status, 'error', `${name}: ${JSON.stringify(result)}`);
  }
});

test('E2 Office: strict OOXML and explicit entries retain package identity', async () => {
  const world = verifyCore.createWindowsWorld();
  const strictXlsx = path.join(tmp, 'office-strict.xlsx');
  writeFileSync(strictXlsx, zipFixture(xlsxEntries(true), true));
  const strictCalc = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: strictXlsx, contains: 'Budget total' }, world);
  assert.equal(strictCalc.status, 'pass', JSON.stringify(strictCalc));

  const documentXml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Strict Writer</w:t></w:r></w:p></w:body></w:document>';
  const strictDocx = path.join(tmp, 'office-strict.docx');
  writeFileSync(strictDocx, zipFixture(docxEntries(documentXml, true), true));
  const strictWriter = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: strictDocx, contains: 'Strict Writer' }, world);
  assert.equal(strictWriter.status, 'pass', JSON.stringify(strictWriter));

  const orphanDocx = path.join(tmp, 'office-orphan-entry.docx');
  writeFileSync(orphanDocx, zipFixture([...docxEntries(documentXml), ['word/orphan.xml', documentXml]], true));
  const orphan = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: orphanDocx, contains: 'Strict Writer', entry: 'word/orphan.xml' }, world);
  assert.equal(orphan.status, 'fail');
  const missingRoot = path.join(tmp, 'office-missing-root-rel.docx');
  writeFileSync(missingRoot, zipFixture([['word/document.xml', documentXml]]));
  const missing = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: missingRoot, contains: 'Strict Writer' }, world);
  assert.equal(missing.status, 'error');

  const wrongAttrs = path.join(tmp, 'office-wrong-attribute-namespace.xlsx');
  const entries = xlsxEntries();
  entries[1][1] = entries[1][1].replace('name="Data"', 'x:name="Data" xmlns:x="urn:wrong"');
  writeFileSync(wrongAttrs, zipFixture(entries));
  const wrong = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: wrongAttrs, contains: 'Budget total' }, world);
  assert.equal(wrong.status, 'error');
});

test('E2 Office: nested paragraphs and deep namespace scopes preserve text without recursion', async () => {
  const world = verifyCore.createWindowsWorld();
  const nested = path.join(tmp, 'office-nested-paragraph.docx');
  writeFileSync(nested, zipFixture(docxEntries('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>A</w:t></w:r><w:p><w:r><w:t>B</w:t></w:r></w:p><w:r><w:t>C</w:t></w:r></w:p></w:body></w:document>'), true));
  const nestedResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: nested, contains: 'ABC' }, world);
  assert.equal(nestedResult.status, 'pass', JSON.stringify(nestedResult));

  const deep = path.join(tmp, 'office-deep-namespaces.docx');
  const depth = 400;
  const opens = Array.from({ length: depth }, (_, i) => `<x:n xmlns:x="urn:test:${i}">`).join('');
  const closes = '</x:n>'.repeat(depth);
  const deepXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>A</w:t>${opens}<w:t>B</w:t>${closes}<w:t>C</w:t></w:r></w:p></w:body></w:document>`;
  writeFileSync(deep, zipFixture(docxEntries(deepXml), true));
  const deepResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: deep, contains: 'ABC' }, world);
  assert.equal(deepResult.status, 'pass', JSON.stringify(deepResult));

  const overLimit = path.join(tmp, 'office-over-depth.docx');
  const excessive = 600;
  const excessiveXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${'<x:n xmlns:x="urn:deep">'.repeat(excessive)}ABC${'</x:n>'.repeat(excessive)}</w:p></w:body></w:document>`;
  writeFileSync(overLimit, zipFixture(docxEntries(excessiveXml), true));
  const excessiveResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: overLimit, contains: 'ABC' }, world);
  assert.equal(excessiveResult.status, 'error', JSON.stringify(excessiveResult));
});

test('E2 Office: XML validity, Word line breaks and bounded reads are fail-closed', async () => {
  const world = verifyCore.createWindowsWorld();
  const docx = path.join(tmp, 'office-line-break.docx');
  writeFileSync(docx, zipFixture(docxEntries('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>A</w:t><w:cr/><w:t>B</w:t></w:r><w:r><x:t xmlns:x="urn:not-wordprocessingml">GHOST-WRONG-NS</x:t></w:r></w:p></w:body></w:document>')));
  const lineBreak = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: docx, contains: 'A\nB' }, world);
  assert.equal(lineBreak.status, 'pass', JSON.stringify(lineBreak));
  const wrongNs = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: docx, contains: 'GHOST-WRONG-NS' }, world);
  assert.equal(wrongNs.status, 'fail');

  const invalid = path.join(tmp, 'office-invalid-xml.docx');
  writeFileSync(invalid, zipFixture(docxEntries('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>A & B</w:t></w:r></w:p></w:body></w:document>')));
  const invalidResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: invalid, contains: 'A & B' }, world);
  assert.equal(invalidResult.status, 'error', JSON.stringify(invalidResult));
  for (const [name, text] of [['literal', 'HIT\u0001'], ['entity', 'HIT&#1;']] as const) {
    const invalidChar = path.join(tmp, `office-invalid-char-${name}.docx`);
    writeFileSync(invalidChar, zipFixture(docxEntries(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)));
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: invalidChar, contains: 'HIT' }, world);
    assert.equal(result.status, 'error', JSON.stringify(result));
  }
  for (const [name, body] of [
    ['attribute', '<w:body><w:p><w:r><w:t bad="A < B">HIT</w:t></w:r></w:p></w:body>'],
    ['comment', '<w:body><!-- bad -- comment --><w:p><w:r><w:t>HIT</w:t></w:r></w:p></w:body>'],
    ['cdata-end', '<w:body><w:p><w:r><w:t>HIT]]></w:t></w:r></w:p></w:body>'],
  ] as const) {
    const invalidLexical = path.join(tmp, `office-invalid-lexical-${name}.docx`);
    writeFileSync(invalidLexical, zipFixture(docxEntries(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${body}</w:document>`)));
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: invalidLexical, contains: 'HIT' }, world);
    assert.equal(result.status, 'error', `${name}: ${JSON.stringify(result)}`);
  }

  const sparse = path.join(tmp, 'office-sparse.xlsx');
  writeFileSync(sparse, Buffer.from([0]));
  truncateSync(sparse, 2 * 1024 * 1024);
  await assert.rejects(world.readFile(sparse, 1024), /有界读取上限/);
  const bounded = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: sparse, contains: 'x', maxArchiveBytes: 1024 }, world);
  assert.equal(bounded.status, 'error');
});

test('E2 Office: related parts and XML lexical semantics cannot be spoofed', async () => {
  const world = verifyCore.createWindowsWorld();
  const related = path.join(tmp, 'office-related-shared-strings.xlsx');
  const relatedEntries = xlsxEntries().map<[string, string]>(([name, xml]) => [name === 'xl/sharedStrings.xml' ? 'xl/strings.xml' : name, xml]);
  relatedEntries[2][1] = relatedEntries[2][1].replace('Target="sharedStrings.xml"', 'Target="strings.xml"');
  relatedEntries.push(['xl/sharedStrings.xml', '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>GHOST-UNRELATED</t></si></sst>']);
  relatedEntries[0][1] = packageContentTypes(relatedEntries.slice(1))!;
  writeFileSync(related, zipFixture(relatedEntries, true));
  const real = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: related, contains: 'Budget total' }, world);
  assert.equal(real.status, 'pass', JSON.stringify(real));
  const unrelated = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: related, contains: 'GHOST-UNRELATED' }, world);
  assert.equal(unrelated.status, 'fail', JSON.stringify(unrelated));

  const phonetic = path.join(tmp, 'office-inline-phonetic.xlsx');
  const phoneticEntries = xlsxEntries();
  phoneticEntries[5][1] = phoneticEntries[5][1].replace('<c r="A1" t="s"><v>2</v></c>', '<c r="A1" t="inlineStr"><is><t>Visible inline</t><rPh><t>GHOST-PHONETIC</t></rPh></is></c>');
  writeFileSync(phonetic, zipFixture(phoneticEntries));
  const phoneticResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: phonetic, contains: 'GHOST-PHONETIC' }, world);
  assert.equal(phoneticResult.status, 'fail', JSON.stringify(phoneticResult));

  const lexical = path.join(tmp, 'office-xml-lexical.docx');
  writeFileSync(lexical, zipFixture(docxEntries('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>A\uE000B</w:t></w:r><w:r><w:t>C\r\nD</w:t></w:r><w:r><w:t>_x005F_x0041_</w:t></w:r></w:p></w:body></w:document>'), true));
  for (const contains of ['A\uE000B', 'C\nD', '_x005F_x0041_']) {
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: lexical, contains }, world);
    assert.equal(result.status, 'pass', `${JSON.stringify(contains)}: ${JSON.stringify(result)}`);
  }

  const malformed = path.join(tmp, 'office-malformed-qname.docx');
  writeFileSync(malformed, zipFixture(docxEntries('<w:document:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>HIT</w:t></w:r></w:p></w:body></w:document:document>')));
  const malformedResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: malformed, contains: 'HIT' }, world);
  assert.equal(malformedResult.status, 'error', JSON.stringify(malformedResult));

  const relocatedSheets = path.join(tmp, 'office-arbitrary-sheet-paths.xlsx');
  const sheetEntries = xlsxEntries().map<[string, string]>(([name, xml]) => [name.replace('worksheets/sheet1.xml', 'data1.xml').replace('worksheets/sheet2.xml', 'data2.xml'), xml.replace('worksheets/sheet1.xml', 'data1.xml').replace('worksheets/sheet2.xml', 'data2.xml')]);
  writeFileSync(relocatedSheets, zipFixture(sheetEntries));
  const sheetResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: relocatedSheets, contains: 'Budget total' }, world);
  assert.equal(sheetResult.status, 'pass', JSON.stringify(sheetResult));

  const relocatedSlide = path.join(tmp, 'office-arbitrary-slide-path.pptx');
  writeFileSync(relocatedSlide, zipFixture([
    ['ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="deck.xml"/></Relationships>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
    ['ppt/deck.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>Related slide</a:t></a:r></a:p></p:sld>'],
  ]));
  const slideResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: relocatedSlide, contains: 'Related slide' }, world);
  assert.equal(slideResult.status, 'pass', JSON.stringify(slideResult));
});

test('E2 Office: XML attributes normalize whitespace without OOXML escape rewriting', async () => {
  const world = verifyCore.createWindowsWorld();
  const escaped = path.join(tmp, 'office-escaped-target.pptx');
  writeFileSync(escaped, zipFixture([
    ['ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/_x005F_slide.xml"/></Relationships>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
    ['ppt/slides/_x005F_slide.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>Escaped target</a:t></a:r></a:p></p:sld>'],
    ['ppt/slides/_slide.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>GHOST-DECOY</a:t></a:r></a:p></p:sld>'],
  ], true));
  const escapedResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: escaped, contains: 'Escaped target' }, world);
  assert.equal(escapedResult.status, 'pass', JSON.stringify(escapedResult));
  const decoy = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: escaped, contains: 'GHOST-DECOY' }, world);
  assert.equal(decoy.status, 'fail', JSON.stringify(decoy));

  const normalized = path.join(tmp, 'office-normalized-sheet.xlsx');
  const normalizedEntries = xlsxEntries();
  normalizedEntries[1][1] = normalizedEntries[1][1].replace('name="Notes"', 'name="Data\nNotes"');
  writeFileSync(normalized, zipFixture(normalizedEntries, true));
  const exact = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: normalized, contains: 'Rich label', sheet: 'Data Notes' }, world);
  assert.equal(exact.status, 'pass', JSON.stringify(exact));
  const literalNewline = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: normalized, contains: 'Rich label', sheet: 'Data\nNotes' }, world);
  assert.equal(literalNewline.status, 'fail', 'literal XML attribute whitespace is normalized before selection');

  const escapedSheet = path.join(tmp, 'office-escaped-sheet.xlsx');
  const escapedSheetEntries = xlsxEntries();
  escapedSheetEntries[1][1] = escapedSheetEntries[1][1].replace('name="Notes"', 'name="_x005F_Notes"');
  writeFileSync(escapedSheet, zipFixture(escapedSheetEntries, true));
  const decodedName = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: escapedSheet, contains: 'Rich label', sheet: '_Notes' }, world);
  assert.equal(decodedName.status, 'pass', JSON.stringify(decodedName));
  const encodedName = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: escapedSheet, contains: 'Rich label', sheet: '_x005F_Notes' }, world);
  assert.equal(encodedName.status, 'fail', 'sheet selectors use the decoded ST_Xstring name');
});

test('E2 Office: attribute volume and root-external CDATA are bounded and rejected', async () => {
  const world = verifyCore.createWindowsWorld();
  const attributeFlood = path.join(tmp, 'office-attribute-flood.docx');
  const attrs = Array.from({ length: 50_000 }, (_, i) => `a${i}="v"`).join(' ');
  writeFileSync(attributeFlood, zipFixture(docxEntries(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ${attrs}><w:body><w:p><w:r><w:t>HIT</w:t></w:r></w:p></w:body></w:document>`), true));
  const floodResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: attributeFlood, contains: 'HIT' }, world);
  assert.equal(floodResult.status, 'error', 'attributes must share the XML work budget');

  const externalCdata = path.join(tmp, 'office-root-cdata.docx');
  writeFileSync(externalCdata, zipFixture(docxEntries('<![CDATA[ \n\t ]]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>HIT</w:t></w:r></w:p></w:body></w:document>'), true));
  const cdataResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: externalCdata, contains: 'HIT' }, world);
  assert.equal(cdataResult.status, 'error', 'CDATA is not legal XML markup outside the root');
});

test('E2 Office: malformed packages and channel limits are errors, absence is a failure', async () => {
  const world = verifyCore.createWindowsWorld();
  const good = path.join(tmp, 'office-limits.xlsx');
  writeFileSync(good, zipFixture(xlsxEntries()));
  const badZip = path.join(tmp, 'office-corrupt.xlsx');
  writeFileSync(badZip, Buffer.from('PK not a complete office package'));
  const badIndex = path.join(tmp, 'office-index.xlsx');
  const entries = xlsxEntries();
  entries[4][1] = entries[4][1].replace('<v>0</v>', '<v>999</v>');
  writeFileSync(badIndex, zipFixture(entries));
  const encrypted = zipFixture(xlsxEntries());
  encrypted.writeUInt16LE(0x800 | 1, 6);
  const encryptedPath = path.join(tmp, 'office-encrypted.xlsx');
  writeFileSync(encryptedPath, encrypted);
  const unsupported = zipFixture(xlsxEntries());
  unsupported.writeUInt16LE(99, 8);
  const unsupportedPath = path.join(tmp, 'office-method.xlsx');
  writeFileSync(unsupportedPath, unsupported);
  for (const check of [
    { kind: 'officeTextContains', path: badZip, contains: 'x' },
    { kind: 'officeTextContains', path: badIndex, contains: 'x' },
    { kind: 'officeTextContains', path: encryptedPath, contains: 'x' },
    { kind: 'officeTextContains', path: unsupportedPath, contains: 'x' },
    { kind: 'officeTextContains', path: good, contains: 'x', maxTextChars: 4 },
    { kind: 'officeTextContains', path: good, contains: 'x', maxArchiveBytes: 1 },
  ]) {
    const r = await verifyCore.evaluateCheck(check, world);
    assert.equal(r.status, 'error', JSON.stringify(check));
  }
  const absent = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: path.join(tmp, 'missing.xlsx'), contains: 'x' }, world);
  assert.equal(absent.status, 'fail');
});

test('E2 Office: package content types and relationship URI segments are validated', async () => {
  const world = verifyCore.createWindowsWorld();
  const document = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Package evidence</w:t></w:r></w:p></w:body></w:document>';
  const base = docxEntries(document);
  const contentTypes = packageContentTypes(base)!;
  const cases: Array<[string, Array<[string, string]>, boolean]> = [
    ['missing-content-types', base, false],
    ['empty-content-types', [['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'], ...base], true],
    ['wrong-main-content-type', [['[Content_Types].xml', contentTypes.replace('wordprocessingml.document.main+xml', 'application/xml')], ...base], true],
    ['double-slash-target', base.map(([name, xml]) => [name, name === '_rels/.rels' ? xml.replace('Target="word/document.xml"', 'Target="word//document.xml"') : xml] as [string, string]), true],
  ];
  const observed: Array<[string, string]> = [];
  for (const [name, entries, includeContentTypes] of cases) {
    const file = path.join(tmp, `office-package-${name}.docx`);
    writeFileSync(file, zipFixture(entries, true, includeContentTypes));
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'Package evidence' }, world);
    observed.push([name, result.status]);
  }
  assert.deepEqual(observed, cases.map(([name]) => [name, 'error']));
  const valid = path.join(tmp, 'office-package-valid.docx');
  writeFileSync(valid, zipFixture(base, true));
  const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: valid, contains: 'Package evidence' }, world);
  assert.equal(result.status, 'pass', JSON.stringify(result));
});

test('E2 Office: mc Ignorable suppresses unsupported subtrees and ProcessContent preserves selected content', async () => {
  const world = verifyCore.createWindowsWorld();
  const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const document = (body: string) => `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:u="urn:office:unsupported" mc:Ignorable="u"><w:body>${body}</w:body></w:document>`;
  const judge = async (name: string, body: string, contains: string) => {
    const file = path.join(tmp, `office-ignorable-${name}.docx`);
    writeFileSync(file, zipFixture(docxEntries(document(body)), true));
    return verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains }, world);
  };
  const ignored = await judge('ignored', `<u:x>${p('GHOST-IGNORED')}</u:x>${p('Visible supported')}`, 'GHOST-IGNORED');
  assert.equal(ignored.status, 'fail', JSON.stringify(ignored));
  const visible = await judge('ignored', `<u:x>${p('GHOST-IGNORED')}</u:x>${p('Visible supported')}`, 'Visible supported');
  assert.equal(visible.status, 'pass', JSON.stringify(visible));
  const processed = await judge('processed', `<mc:AlternateContent><mc:Choice ProcessContent="u"><u:x>${p('Visible processed')}</u:x></mc:Choice><mc:Fallback>${p('GHOST-FALLBACK')}</mc:Fallback></mc:AlternateContent>`, 'Visible processed');
  assert.equal(processed.status, 'pass', JSON.stringify(processed));
  const fallback = await judge('processed', `<mc:AlternateContent><mc:Choice ProcessContent="u"><u:x>${p('Visible processed')}</u:x></mc:Choice><mc:Fallback>${p('GHOST-FALLBACK')}</mc:Fallback></mc:AlternateContent>`, 'GHOST-FALLBACK');
  assert.equal(fallback.status, 'fail', JSON.stringify(fallback));
  const unsupportedRequires = await judge('unsupported-requires', `<mc:AlternateContent><mc:Choice Requires="u">${p('GHOST-REQUIRES')}</mc:Choice><mc:Fallback>${p('Visible fallback')}</mc:Fallback></mc:AlternateContent>`, 'Visible fallback');
  assert.equal(unsupportedRequires.status, 'pass', JSON.stringify(unsupportedRequires));
  const unknownPrefix = path.join(tmp, 'office-ignorable-unknown-prefix.docx');
  writeFileSync(unknownPrefix, zipFixture(docxEntries(document(p('HIT')).replace('mc:Ignorable="u"', 'mc:Ignorable="missing"')), true));
  const unknown = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: unknownPrefix, contains: 'HIT' }, world);
  assert.equal(unknown.status, 'error', JSON.stringify(unknown));
});

test('E2 Office: ST_Xstring decoding is limited to SpreadsheetML strings and sheet names', async () => {
  const world = verifyCore.createWindowsWorld();
  const docx = path.join(tmp, 'office-xstring-domain.docx');
  writeFileSync(docx, zipFixture(docxEntries('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>_x0041_</w:t></w:r><w:r><w:t>_x005F_x0041_</w:t></w:r></w:p></w:body></w:document>'), true));
  for (const [contains, status] of [['_x0041_', 'pass'], ['A', 'fail'], ['_x005F_x0041_', 'pass']] as const) {
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: docx, contains }, world);
    assert.equal(result.status, status, `docx ${contains}: ${JSON.stringify(result)}`);
  }
  const pptx = path.join(tmp, 'office-xstring-domain.pptx');
  writeFileSync(pptx, zipFixture([
    ['ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
    ['ppt/slides/slide1.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>_x0041_</a:t></a:r></a:p></p:sld>'],
  ], true));
  const slideLiteral = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: pptx, contains: '_x0041_' }, world);
  assert.equal(slideLiteral.status, 'pass', JSON.stringify(slideLiteral));
  const slideDecoded = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: pptx, contains: 'A' }, world);
  assert.equal(slideDecoded.status, 'fail', JSON.stringify(slideDecoded));

  const xlsx = path.join(tmp, 'office-xstring-domain.xlsx');
  const entries = xlsxEntries();
  entries[3][1] = entries[3][1].replace('<t>Budget total</t>', '<t>_x0041_</t>');
  writeFileSync(xlsx, zipFixture(entries, true));
  const calcDecoded = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: xlsx, contains: 'A' }, world);
  assert.equal(calcDecoded.status, 'pass', JSON.stringify(calcDecoded));
});

test('E2 Office review: declared-but-unknown Requires cannot manufacture visible text', async () => {
  const world = verifyCore.createWindowsWorld();
  const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w14="urn:future:not-proven" xmlns:u="urn:unrelated" mc:Ignorable="u"><w:body><mc:AlternateContent><mc:Choice Requires="w14"><w:p><w:r><w:t>GHOST-REQUIRES</w:t></w:r></w:p></mc:Choice><mc:Fallback><w:p><w:r><w:t>VISIBLE-FALLBACK</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent></w:body></w:document>';
  const file = path.join(tmp, 'office-review-requires.docx');
  writeFileSync(file, zipFixture(docxEntries(xml), true));
  for (const contains of ['GHOST-REQUIRES', 'VISIBLE-FALLBACK']) {
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains }, world);
    assert.equal(result.status, 'error', `${contains}: ${JSON.stringify(result)}`);
  }
});

test('E2 Office review: XML empty-element syntax and CDATA lexical domains are exact', async () => {
  const world = verifyCore.createWindowsWorld();
  const judge = async (name: string, body: string, contains: string) => {
    const file = path.join(tmp, `office-review-lexical-${name}.docx`);
    writeFileSync(file, zipFixture(docxEntries(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${body}</w:document>`), true));
    return verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains }, world);
  };
  const malformed = await judge('empty-element', '<w:body><w:p / ><w:r><w:t>MALFORMED-HIT</w:t></w:r></w:p></w:body>', 'MALFORMED-HIT');
  assert.equal(malformed.status, 'error', JSON.stringify(malformed));
  const spacedBeforeSlash = await judge('valid-empty-element', '<w:body><w:p /><w:p><w:r><w:t>VALID-HIT</w:t></w:r></w:p></w:body>', 'VALID-HIT');
  assert.equal(spacedBeforeSlash.status, 'pass', JSON.stringify(spacedBeforeSlash));
  const cdata = await judge('cdata-doctype', '<w:body><w:p><w:r><w:t><![CDATA[<!DOCTYPE safe>]]></w:t></w:r></w:p></w:body>', '<!DOCTYPE safe>');
  assert.equal(cdata.status, 'pass', JSON.stringify(cdata));
  const actualDtd = await judge('actual-dtd', '<!DOCTYPE w:document [<!ENTITY x "GHOST">]><w:body><w:p><w:r><w:t>&x;</w:t></w:r></w:p></w:body>', 'GHOST');
  assert.equal(actualDtd.status, 'error', JSON.stringify(actualDtd));
});

test('E2 Office review: selected OPC roles require their exact content types', async () => {
  const world = verifyCore.createWindowsWorld();
  const document = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>MIME-HIT</w:t></w:r></w:p></w:body></w:document>';
  const base = docxEntries(document);
  const types = packageContentTypes(base)!;
  const cases: Array<[string, Array<[string, string]>]> = [
    ['main-part', [['[Content_Types].xml', types.replace('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml', 'application/octet-stream')], ...base]],
    ['relationships', [['[Content_Types].xml', types.replace('application/vnd.openxmlformats-package.relationships+xml', 'application/octet-stream')], ...base]],
  ];
  for (const [name, entries] of cases) {
    const file = path.join(tmp, `office-review-mime-${name}.docx`);
    writeFileSync(file, zipFixture(entries, true, false));
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'MIME-HIT' }, world);
    assert.equal(result.status, 'error', `${name}: ${JSON.stringify(result)}`);
  }
  const xlsx = path.join(tmp, 'office-review-mime-worksheet.xlsx');
  const workbook = xlsxEntries();
  workbook[0][1] = workbook[0][1].replace('application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml', 'application/octet-stream');
  writeFileSync(xlsx, zipFixture(workbook, true, false));
  const worksheet = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: xlsx, contains: 'Budget total' }, world);
  assert.equal(worksheet.status, 'error', JSON.stringify(worksheet));
});

test('E2 Office review: OPC part URIs reject malformed encoding and raw spaces', async () => {
  const world = verifyCore.createWindowsWorld();
  for (const [name, part] of [['percent', 'word/doc%GGument.xml'], ['space', 'word/my document.xml']] as const) {
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>URI-HIT</w:t></w:r></w:p></w:body></w:document>`;
    const entries: Array<[string, string]> = [
      [part, xml],
      ['_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${part}"/></Relationships>`],
      ['[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ];
    const file = path.join(tmp, `office-review-uri-${name}.docx`);
    writeFileSync(file, zipFixture(entries, true, false));
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'URI-HIT' }, world);
    assert.equal(result.status, 'error', `${name}: ${JSON.stringify(result)}`);
  }
});

test('E2 Office review: OPC identity is ASCII case-insensitive and absolute internal targets work', async () => {
  const world = verifyCore.createWindowsWorld();
  const document = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>CASE-HIT</w:t></w:r></w:p></w:body></w:document>';
  const types = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/WORD/DOCUMENT.XML" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  for (const [name, target] of [['case', 'WORD/DOCUMENT.XML'], ['absolute', '/word/document.xml']] as const) {
    const entries: Array<[string, string]> = [
      ['[Content_Types].xml', types],
      ['word/document.xml', document],
      ['_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${target}"/></Relationships>`],
    ];
    const file = path.join(tmp, `office-review-opc-${name}.docx`);
    writeFileSync(file, zipFixture(entries, true, false));
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'CASE-HIT' }, world);
    assert.equal(result.status, 'pass', `${name}: ${JSON.stringify(result)}`);
  }
  const duplicate = path.join(tmp, 'office-review-opc-duplicate.docx');
  writeFileSync(duplicate, zipFixture([
    ['[Content_Types].xml', types], ['word/document.xml', document], ['WORD/DOCUMENT.XML', document],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
  ], true, false));
  const ambiguous = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: duplicate, contains: 'CASE-HIT' }, world);
  assert.equal(ambiguous.status, 'error', JSON.stringify(ambiguous));
});

test('E2 Office review: absent relationship targets fail without claiming a broken channel', async () => {
  const world = verifyCore.createWindowsWorld();
  const document = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>ABSENT-HIT</w:t></w:r></w:p></w:body></w:document>';
  const base: Array<[string, string]> = [
    ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>'],
    ...docxEntries(document).filter(([name]) => name !== 'word/document.xml'),
  ];
  const main = path.join(tmp, 'office-review-missing-main.docx');
  writeFileSync(main, zipFixture(base, true, false));
  const mainResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: main, contains: 'ABSENT-HIT' }, world);
  assert.equal(mainResult.status, 'fail', JSON.stringify(mainResult));

  const workbook = xlsxEntries().filter(([name]) => name !== 'xl/worksheets/sheet1.xml');
  workbook[0][1] = workbook[0][1].replace(/<Override PartName="\/xl\/worksheets\/sheet1\.xml"[^>]*\/>/, '');
  const sheet = path.join(tmp, 'office-review-missing-sheet.xlsx');
  writeFileSync(sheet, zipFixture(workbook, true));
  const sheetResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: sheet, contains: 'Budget total', sheet: 'Data' }, world);
  assert.equal(sheetResult.status, 'fail', JSON.stringify(sheetResult));
});

test('E2 Office review: missing referenced content cannot be hidden by surviving parts', async () => {
  const world = verifyCore.createWindowsWorld();
  const workbook = xlsxEntries().filter(([name]) => name !== 'xl/worksheets/sheet1.xml');
  workbook[0][1] = workbook[0][1].replace(/<Override PartName="\/xl\/worksheets\/sheet1\.xml"[^>]*\/>/, '');
  const file = path.join(tmp, 'office-review-missing-worksheet.xlsx');
  writeFileSync(file, zipFixture(workbook, true));
  const whole = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'Rich label' }, world);
  assert.equal(whole.status, 'fail', JSON.stringify(whole));
  const surviving = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'Rich label', sheet: 'Notes' }, world);
  assert.equal(surviving.status, 'pass', JSON.stringify(surviving));

  const missingShared = xlsxEntries().filter(([name]) => name !== 'xl/sharedStrings.xml');
  missingShared[0][1] = missingShared[0][1].replace(/<Override PartName="\/xl\/sharedStrings\.xml"[^>]*\/>/, '');
  const sharedFile = path.join(tmp, 'office-review-missing-shared.xlsx');
  writeFileSync(sharedFile, zipFixture(missingShared, true));
  const shared = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: sharedFile, contains: 'inline & value', sheet: 'Data' }, world);
  assert.equal(shared.status, 'fail', JSON.stringify(shared));
  assert.match(shared.raw, /sharedStrings 部件缺席/);

  const slideEntries: Array<[string, string]> = [
    ['[Content_Types].xml', ''],
    ['ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>'],
    ['ppt/slides/slide2.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><a:p><a:r><a:t>SURVIVING-SLIDE</a:t></a:r></a:p></p:spTree></p:cSld></p:sld>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
  ];
  slideEntries[0][1] = packageContentTypes(slideEntries.slice(1))!.replace(/<Override PartName="\/ppt\/slides\/slide1\.xml"[^>]*\/>/, '');
  const slide = path.join(tmp, 'office-review-missing-slide.pptx');
  writeFileSync(slide, zipFixture(slideEntries, true, false));
  const slideResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: slide, contains: 'SURVIVING-SLIDE' }, world);
  assert.equal(slideResult.status, 'fail', JSON.stringify(slideResult));
  const explicitSurvivor = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: slide, contains: 'SURVIVING-SLIDE', entry: 'ppt/slides/slide2.xml' }, world);
  assert.equal(explicitSurvivor.status, 'pass', JSON.stringify(explicitSurvivor));
});

test('E2 Office review: XML whitespace and declaration grammar use XML S exactly', async () => {
  const world = verifyCore.createWindowsWorld();
  const root = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>HIT</w:t></w:r></w:p></w:body></w:document>';
  const cases: Array<[string, string]> = [
    ['nbsp-start', root.replace('<w:document ', '<w:document\u00a0')],
    ['nbsp-empty', root.replace('<w:p>', '<w:p\u00a0/>')],
    ['nbsp-end', root.replace('</w:document>', '</w:document\u00a0>')],
    ['nbsp-outside', `${root}\u00a0`],
    ['uppercase-declaration', `<?XML version="1.0"?>${root}`],
  ];
  for (const [name, xml] of cases) {
    const file = path.join(tmp, `office-review-xml-space-${name}.docx`);
    writeFileSync(file, zipFixture(docxEntries(xml), true));
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'HIT' }, world);
    assert.equal(result.status, 'error', `${name}: ${JSON.stringify(result)}`);
  }
  const valid = path.join(tmp, 'office-review-xml-space-valid.docx');
  writeFileSync(valid, zipFixture(docxEntries(`<?xml version="1.0" encoding="UTF-8"?>\n${root}`), true));
  const validResult = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: valid, contains: 'HIT' }, world);
  assert.equal(validResult.status, 'pass', JSON.stringify(validResult));
});

test('E2 Office review: SpreadsheetML values require their direct schema parents', async () => {
  const world = verifyCore.createWindowsWorld();
  const cases: Array<[string, string, string, 'fail' | 'error']> = [
    ['nested-value', '<c><x><v>GHOST-NESTED-VALUE</v></x></c>', 'GHOST-NESTED-VALUE', 'fail'],
    ['nested-inline', '<c t="inlineStr"><x><t>GHOST-NESTED-INLINE</t></x></c>', 'GHOST-NESTED-INLINE', 'fail'],
    ['value-child', '<c><v>42<x:v>GHOST-VALUE-CHILD</x:v></v></c>', '42', 'error'],
  ];
  for (const [name, cell, contains, expected] of cases) {
    const entries = xlsxEntries();
    entries[4][1] = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:x="urn:not-spreadsheetml"><sheetData><row>${cell}</row></sheetData></worksheet>`;
    const file = path.join(tmp, `office-review-${name}.xlsx`);
    writeFileSync(file, zipFixture(entries, true));
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains }, world);
    assert.equal(result.status, expected, `${name}: ${JSON.stringify(result)}`);
  }
  const sharedEntries = xlsxEntries();
  sharedEntries[3][1] = '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:x="urn:not-spreadsheetml"><si><x><t>GHOST-SHARED-VALUE</t></x></si></sst>';
  sharedEntries[5][1] = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c t="s"><v>0</v></c></row></sheetData></worksheet>';
  const sharedFile = path.join(tmp, 'office-review-nested-shared-value.xlsx');
  writeFileSync(sharedFile, zipFixture(sharedEntries, true));
  const shared = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: sharedFile, contains: 'GHOST-SHARED-VALUE' }, world);
  assert.equal(shared.status, 'fail', JSON.stringify(shared));
});

test('E2 Office review: absolute worksheet targets resolve from the package root, not the owner directory', async () => {
  const world = verifyCore.createWindowsWorld();
  const entries = xlsxEntries();
  entries[2][1] = entries[2][1].replace('Target="worksheets/sheet1.xml"', 'Target="/xl/worksheets/sheet1.xml"');
  entries.push(['xl/xl/worksheets/sheet1.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c t="inlineStr"><is><t>GHOST-OWNER-PREFIX</t></is></c></row></sheetData></worksheet>']);
  entries[0][1] = packageContentTypes(entries.slice(1))!;
  const file = path.join(tmp, 'office-review-absolute-worksheet.xlsx');
  writeFileSync(file, zipFixture(entries, true));
  const real = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'Budget total', sheet: 'Data' }, world);
  assert.equal(real.status, 'pass', JSON.stringify(real));
  const decoy = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'GHOST-OWNER-PREFIX', sheet: 'Data' }, world);
  assert.equal(decoy.status, 'fail', JSON.stringify(decoy));
});

test('E2 Office review: PPTX extension lists cannot manufacture slide paragraphs', async () => {
  const world = verifyCore.createWindowsWorld();
  const slide = '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>REAL-SLIDE-TEXT</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:extLst><p:ext><a:p><a:r><a:t>GHOST-EXTENSION-TEXT</a:t></a:r></a:p></p:ext></p:extLst></p:sld>';
  const file = path.join(tmp, 'office-review-pptx-extension-text.pptx');
  writeFileSync(file, zipFixture([
    ['ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
    ['ppt/slides/slide1.xml', slide],
  ], true));
  const real = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'REAL-SLIDE-TEXT' }, world);
  assert.equal(real.status, 'pass', JSON.stringify(real));
  const ghost = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'GHOST-EXTENSION-TEXT' }, world);
  assert.equal(ghost.status, 'fail', JSON.stringify(ghost));
});

test('E2 Office review: supported Ignorable namespaces remain visible in elements and Choices', async () => {
  const world = verifyCore.createWindowsWorld();
  const shape = (text: string) => `<p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const body = `${shape('SUPPORTED-IGNORABLE-TEXT')}<mc:AlternateContent><mc:Choice Requires="a">${shape('SUPPORTED-CHOICE-TEXT')}</mc:Choice><mc:Fallback>${shape('GHOST-FALLBACK-TEXT')}</mc:Fallback></mc:AlternateContent>`;
  const slide = `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="a"><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
  const file = path.join(tmp, 'office-review-supported-ignorable.pptx');
  writeFileSync(file, zipFixture([
    ['ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
    ['ppt/slides/slide1.xml', slide],
  ], true));
  for (const contains of ['SUPPORTED-IGNORABLE-TEXT', 'SUPPORTED-CHOICE-TEXT']) {
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains }, world);
    assert.equal(result.status, 'pass', `${contains}: ${JSON.stringify(result)}`);
  }
  const ghost = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'GHOST-FALLBACK-TEXT' }, world);
  assert.equal(ghost.status, 'fail', JSON.stringify(ghost));
});

test('E2 Office review: ZIP directory entries do not become selectable OPC parts', async () => {
  const world = verifyCore.createWindowsWorld();
  const file = path.join(tmp, 'office-review-directory-entry.xlsx');
  writeFileSync(file, zipFixture([['xl/worksheets/', ''], ...xlsxEntries()], true));
  const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'Budget total' }, world);
  assert.equal(result.status, 'pass', JSON.stringify(result));
  const explicit = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains: 'Budget total', entry: 'xl/worksheets/' }, world);
  assert.equal(explicit.status, 'fail', JSON.stringify(explicit));
});

test('E2 Office review: ST_Xstring decoding follows complete SpreadsheetML values', async () => {
  const world = verifyCore.createWindowsWorld();
  const entries = xlsxEntries();
  entries[3][1] = '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>_x00<!--cut-->41_</t></si><si><t>Budget</t></si></sst>';
  entries[4][1] = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>_x0031_</v></c><c t="str"><f>"A"</f><v>_x0041_</v></c><c t="inlineStr"><is><t>_x00<![CDATA[41_]]></t></is></c></row></sheetData></worksheet>';
  const file = path.join(tmp, 'office-review-xstring-values.xlsx');
  writeFileSync(file, zipFixture(entries, true));
  for (const contains of ['A', 'Budget']) {
    const result = await verifyCore.evaluateCheck({ kind: 'officeTextContains', path: file, contains, entry: 'xl/worksheets/sheet1.xml' }, world);
    assert.equal(result.status, 'pass', `${contains}: ${JSON.stringify(result)}`);
  }
});

test('E2 Office: schema rejects ambiguous selectors and unsafe limits before observation', () => {
  for (const check of [
    { kind: 'officeTextContains', path: 'x.docx' },
    { kind: 'officeTextContains', path: 'x.docx', contains: '' },
    { kind: 'officeTextContains', path: 'x.docx', contains: 'x', entry: '' },
    { kind: 'officeTextContains', path: 'x.xlsx', contains: 'x', entry: 'xl/worksheets/sheet1.xml', sheet: 'Data' },
    { kind: 'officeTextContains', path: 'x.docx', contains: 'x', sheet: 'Data' },
    { kind: 'officeTextContains', path: 'x.xlsx', contains: 'x', maxArchiveBytes: 0 },
    { kind: 'officeTextContains', path: 'x.xlsx', contains: 'x', maxTextChars: Infinity },
  ]) assert.equal(verifyCore.validateVerifyBlock({ checks: [check] }).ok, false, JSON.stringify(check));
});

test('W2-3 E2d: 通道错误与判定失败严格分离(resultContract 诚实降级原则)', async () => {
  const broken = verifyCore.createMockWorld({ listProcesses: async () => { throw new Error('channel down'); } });
  const r = await verifyCore.evaluateVerify({ checks: [{ kind: 'processRunning', name: 'x.exe' }] }, broken);
  assert.equal(r.checks[0].status, 'error'); // 观察通道坏 ≠ 条件为假
  assert.equal(r.pass, false);
  assert.equal(r.channelError, true);       // 但通道坏 ⇒ 绝不放行
});

test('W2-3 E2e: 未登记谓词被拒(结构校验 fail-fast + 运行期双防线)', async () => {
  assert.equal(verifyCore.validateVerifyBlock({ checks: [{ kind: 'telepathy' }] }).ok, false);
  assert.equal(verifyCore.validateVerifyBlock({ checks: [{ kind: 'fileExists' }] }).ok, false);
  assert.equal(verifyCore.validateVerifyBlock({ mode: 'sometimes', checks: [{ kind: 'envVar', name: 'X' }] }).ok, false);
  const rt = await verifyCore.evaluateCheck({ kind: 'telepathy' }, verifyCore.createMockWorld());
  assert.equal(rt.status, 'error');
});

test('W2-3 E2f: suite-*.json 的 verify 块全部结构合法', () => {
  const benchDir = fileURLToPath(new URL('../bench/', import.meta.url));
  const files = readdirSync(benchDir).filter((f) => /^suite-.*\.json$/.test(f));
  assert.ok(files.length >= 5, `suite 文件数(得 ${files.length})`);
  let blocks = 0;
  for (const f of files) {
    const parsed = JSON.parse(readFileSync(path.join(benchDir, f), 'utf8'));
    const suite: any[] = Array.isArray(parsed) ? parsed : parsed.tasks; // ΝΩ-39 新格式 {sprp,tasks} 同律装载
    for (const t of suite) {
      if (!t.verify) continue;
      blocks += 1;
      const v = verifyCore.validateVerifyBlock(t.verify);
      assert.ok(v.ok, `${f}#${t.id}: ${v.errors.join('; ')}`);
    }
  }
  assert.ok(blocks >= 3, `verify 块示例数(得 ${blocks})`);
});

test('W2-3 E2g: doctor 规则候选草稿 —— 人工蒸馏前置字段齐全', async () => {
  const mock = verifyCore.createMockWorld({ listProcesses: async () => ({ ok: true, items: [], raw: 'mock' }) });
  const vr = await verifyCore.evaluateVerify({ checks: [{ kind: 'processRunning', name: 'notepad.exe' }] }, mock);
  const cand = verifyCore.buildDoctorRuleCandidate({
    suiteFile: 'bench/suite-w2.json', task: { id: 't', expect: ['x'] },
    runRecord: { failedExpectations: [] }, verifyResult: vr,
    gateVerdict: { verdict: 'flaky', runs: 6, pHat: 0.5, ci: sprtCore.wilsonCI(3, 6) },
  });
  assert.equal(cand.schema, 'doctor-rule-candidate/draft-1');
  assert.equal(cand.status, 'needs-human-distillation'); // 草稿不自动入库
  assert.equal(cand.failingPredicates.length, 1);
  assert.ok(cand.hypothesis.includes('自报')); // 轨迹匹配+核查失败 ⇒ 假阳性自报假设
  assert.equal(cand.proposedRule.severity, 'major'); // flaky ⇒ major(非 critical)
});

// ─── E3:SPRT 三态 + 预算 + 统计函数 ───

test('W2-3 E3a: 边界公式与 src/popupDetector.ts 的 SprtPopupFilter 同式', () => {
  const s = new sprtCore.BernoulliSprt();
  assert.ok(Math.abs(s.acceptBound - Math.log((1 - sprtCore.SPRT_BETA) / sprtCore.SPRT_ALPHA)) < 1e-12);
  assert.ok(Math.abs(s.rejectBound - Math.log(sprtCore.SPRT_BETA / (1 - sprtCore.SPRT_ALPHA))) < 1e-12);
  assert.ok(Math.abs(s.acceptBound - Math.log(19)) < 1e-9); // α=β=0.05 ⇒ A=ln(19)
});

test('W2-3 E3b: 三连败 ⇒ deterministic-fail(3 次即收口,期望样本量最优)', () => {
  const g = sprtCore.createRegressionGate();
  assert.equal(g.push(false).action, 'continue'); // P0=0.30:单败不收口,复跑通道开口
  assert.equal(g.push(false).action, 'continue'); // 两败 LLR≈−2.51 > B≈−2.94
  const st = g.push(false);
  assert.equal(st.action, 'settled');
  assert.equal(st.verdict.verdict, 'deterministic-fail');
  assert.equal(st.verdict.runs, 3);
});

test('ΠΑΝ-97 E3c: 零失败须凑满 MIN_PASS_N=5 才判 deterministic-pass(双侧触发,首发通过不再 n=1 放行)', () => {
  const g = sprtCore.createRegressionGate();
  let st = g.push(true); // 首发通过进门 —— 旧版在此即判 deterministic-pass(C2-6 H-4 单侧放行,已封堵)
  assert.equal(st.action, 'continue');
  assert.equal(g.runCount(), 1);
  st = g.push(true); st = g.push(true); st = g.push(true);
  assert.equal(st.action, 'continue'); // n=4 < 5:SPRT 即便已向 H1 漂移也不收口
  st = g.push(true);
  assert.equal(st.action, 'settled');
  assert.equal(st.verdict.verdict, 'deterministic-pass');
  assert.equal(st.verdict.flavor, 'zero-failure');
  assert.equal(st.verdict.runs, sprtCore.MIN_PASS_N);
  assert.equal(sprtCore.MIN_PASS_N, 5);
});

test('ΠΑΝ-97 E3c2: 零失败但复跑预算凑不满下限 ⇒ flaky(below-min-sample),不得冒称确定性', () => {
  const g = sprtCore.createRegressionGate({ maxReruns: 2 }); // 最多 1+2=3 跑 < 5
  let st = g.push(true);
  st = g.push(true);
  st = g.push(true);
  assert.equal(st.action, 'settled');
  assert.equal(st.verdict.verdict, 'flaky');
  assert.equal(st.verdict.flavor, 'below-min-sample');
  assert.equal(st.verdict.pHat, 1); // 观测全过 —— 但样本未达下限,只能诚实报 flaky
  assert.ok(st.verdict.ci.low > 0); // Wilson CI 不塌缩到 [1,1]
});

test('ΠΑΝ-97 E3c3: PASS 臂开门后照样抓失败(首发过 + 四连败 ⇒ deterministic-fail)', () => {
  const g = sprtCore.createRegressionGate();
  let st = g.push(true); // 双侧:PASS 首发进门,复跑通道已开
  st = g.push(false); st = g.push(false); st = g.push(false);
  assert.equal(st.action, 'continue'); // LLR≈−2.78 仍未越 B≈−2.94
  st = g.push(false);
  assert.equal(st.action, 'settled');
  assert.equal(st.verdict.verdict, 'deterministic-fail');
  assert.equal(st.verdict.runs, 5);
});

test('W2-3 E3d: 一败 + 连胜至 H1 ⇒ flaky(high-rate)—— 有失败不得冒充确定性', () => {
  const g = sprtCore.createRegressionGate();
  let st = g.push(false);
  while (st.action === 'continue') st = g.push(true);
  assert.equal(st.verdict.verdict, 'flaky');
  assert.equal(st.verdict.flavor, 'high-rate');
  assert.equal(st.verdict.sprt.decision, 'H1');
  assert.ok(st.verdict.pHat > 0.8 && st.verdict.pHat < 1);
});

test('W2-3 E3e: 交替胜负 ⇒ flaky(indifference-zone),预算上限强制收口', () => {
  const g = sprtCore.createRegressionGate();
  let st = g.push(false);
  let i = 0;
  while (st.action === 'continue') { i += 1; st = g.push(i % 2 === 1); }
  assert.equal(st.verdict.verdict, 'flaky');
  assert.equal(st.verdict.flavor, 'indifference-zone');
  assert.equal(st.verdict.runs, 1 + sprtCore.MAX_RERUNS); // 复跑上限防预算爆炸
  assert.ok(Math.abs(st.verdict.pHat - 0.5) < 1e-4);
  assert.ok(st.verdict.ci.high - st.verdict.ci.low > 0.3); // 小样本 CI 宽,不假装精度
});

test('W2-3 E3f: 两比例 z 检验已知数值(10/50 vs 20/50 ⇒ p≈0.0291)', () => {
  const t = sprtCore.twoProportionTest(10, 50, 20, 50);
  assert.ok(Math.abs(t.z - -2.1822) < 0.001);
  assert.ok(Math.abs(t.p - 0.0291) < 0.0005);
  assert.equal(sprtCore.twoProportionTest(5, 10, 5, 10).p, 1);
  assert.ok(sprtCore.twoProportionTest(0, 10, 10, 10).p < 0.001);
});

test('W2-3 E3g: McNemar 精确 + Wilson CI 数值', () => {
  assert.ok(Math.abs(sprtCore.mcNemarExact(0, 3).p - 0.25) < 1e-9); // 2×(1/8)
  assert.equal(sprtCore.mcNemarExact(0, 0).p, 1);
  const ci = sprtCore.wilsonCI(9, 10);
  assert.ok(Math.abs(ci.low - 0.5959) < 0.001);
  assert.ok(Math.abs(ci.high - 0.9821) < 0.001);
  assert.ok(sprtCore.wilsonCI(50, 100).high - sprtCore.wilsonCI(50, 100).low
          < sprtCore.wilsonCI(5, 10).high - sprtCore.wilsonCI(5, 10).low); // CI 随 n 收窄
});

// ─── ΠΑΝ-97/98/99:bench 统计门语义修复(C2-6 H-4/H-5/M-6) ───

test('ΠΑΝ-98: compareWithBaseline 只用两版本共有任务子集(同总体),新增任务不进 z 检验', () => {
  const prevPath = path.join(tmp, 'pan98-prev.json');
  writeFileSync(prevPath, JSON.stringify({ schema: 'w2bench-report/1', results: [
    { id: 'alpha', pass: true, taskSpecSha256: SPEC_A }, { id: 'beta', pass: false, taskSpecSha256: SPEC_A }, { id: 'retired', pass: true, taskSpecSha256: SPEC_A },
  ] }), 'utf8');
  const cur = [
    { id: 'alpha', taskSpecSha256: SPEC_A, gate: { verdict: 'deterministic-pass' } },
    { id: 'beta', taskSpecSha256: SPEC_A, gate: { verdict: 'deterministic-pass' } }, // 共有任务上的真实改善
    { id: 'fresh', taskSpecSha256: SPEC_A, gate: { verdict: 'deterministic-pass' } }, // 当前新增:旧口径会进 z 的分子分母(不同总体)
  ];
  const cmp = battery.compareWithBaseline(cur, prevPath);
  assert.equal(cmp.shared.tasks, 2);
  assert.equal(cmp.shared.currentPass, 2);
  assert.equal(cmp.shared.baselinePass, 1);
  assert.deepEqual(cmp.current.currentOnlyTasks, ['fresh']); // 新增任务单列,不进检验
  assert.deepEqual(cmp.current.baselineOnlyTasks, ['retired']);
  assert.equal(cmp.mcNemar.b, 0); // 配对不一致对也只在共有子集上数
  assert.equal(cmp.mcNemar.c, 1); // beta:旧败新过
  // 手算(共有子集同总体 2/2 vs 1/2):pooled=0.75,z=0.5/sqrt(0.1875)≈1.1547;
  // 旧「当前全量 vs 基线子集」口径(3/3 vs 1/2)会得 z≈1.3693 —— 两个不同总体相比的伪口径
  assert.ok(Math.abs(cmp.twoProportionZ.z - 1.1547) < 0.001);
  assert.equal(cmp.twoProportionZ.p1Hat, 1);  // 共有子集,非全量 3/3
  assert.equal(cmp.twoProportionZ.p2Hat, 0.5);
  assert.equal(cmp.wilson.current.n, 2);       // Wilson CI 亦为共有子集口径
  assert.equal(cmp.mder.n1, 2);                // MDER 功效前置保留,按共有子集两侧 n 计算
  assert.equal(cmp.mder.value, 1);             // n=2 vs 2 ⇒ MDER 夹上限(功效前置如实报)
  assert.ok(cmp.verdictHint.includes('样本不足')); // n<20 拒判不变
});

test('ΠΑΝ-98: 两版本无共有任务 ⇒ 一切比例检验诚显拒绝,不造数', () => {
  const disjointPath = path.join(tmp, 'pan98-disjoint.json');
  writeFileSync(disjointPath, JSON.stringify({ results: [{ id: 'old', pass: true, taskSpecSha256: SPEC_A }] }), 'utf8');
  const cmp = battery.compareWithBaseline([{ id: 'new', taskSpecSha256: SPEC_A, gate: { verdict: 'deterministic-pass' } }], disjointPath);
  assert.equal(cmp.shared.tasks, 0);
  assert.equal(cmp.twoProportionZ, null);
  assert.equal(cmp.mcNemar, null);
  assert.equal(cmp.mder, null);
  assert.ok(cmp.verdictHint.includes('无共有任务'));
});

test('D-G231: baseline comparison rejects same-id tasks with different specification hashes', () => {
  const baselinePath = path.join(tmp, 'd-g231-drift.json');
  writeFileSync(baselinePath, JSON.stringify({ results: [
    { id: 'alpha', pass: true, taskSpecSha256: 'a'.repeat(64) },
  ] }));
  assert.throws(() => battery.compareWithBaseline([
    { id: 'alpha', taskSpecSha256: 'b'.repeat(64), gate: { verdict: 'deterministic-pass' } },
  ], baselinePath), /taskSpecSha256/i);
});

test('D-G231: baseline comparison rejects missing hashes instead of trusting task ids', () => {
  for (const [name, baselineRows, currentRows] of [
    ['baseline', [{ id: 'alpha', pass: true }], [{ id: 'alpha', taskSpecSha256: 'a'.repeat(64), gate: { verdict: 'deterministic-pass' } }]],
    ['current', [{ id: 'alpha', pass: true, taskSpecSha256: 'a'.repeat(64) }], [{ id: 'alpha', gate: { verdict: 'deterministic-pass' } }]],
  ] as const) {
    const baselinePath = path.join(tmp, `d-g231-missing-${name}.json`);
    writeFileSync(baselinePath, JSON.stringify({ results: baselineRows }));
    assert.throws(() => battery.compareWithBaseline([...currentRows], baselinePath), /taskSpecSha256/i);
  }
});

test('D-G231: baseline comparison rejects duplicate task ids on either side', () => {
  const row = { id: 'alpha', taskSpecSha256: 'a'.repeat(64) };
  const baselinePath = path.join(tmp, 'd-g231-duplicate-baseline.json');
  writeFileSync(baselinePath, JSON.stringify({ results: [row, { ...row, pass: true }] }));
  assert.throws(() => battery.compareWithBaseline([{ ...row, gate: { verdict: 'deterministic-pass' } }], baselinePath), /重复|duplicate/i);
  assert.throws(() => battery.compareWithBaseline([
    { ...row, gate: { verdict: 'deterministic-pass' } }, { ...row, gate: { verdict: 'flaky' } },
  ], path.join(tmp, 'pan98-prev.json')), /重复|duplicate/i);
});

test('ΠΑΝ-99: 无 verify 块 ⇒ deterministic-* 降格 self-reported-*(不计入 deterministic 判定)', () => {
  const detPass = { schema: 'w2bench-gate-verdict/1', verdict: 'deterministic-pass', flavor: 'zero-failure', runs: 5, passes: 5, failures: 0, pHat: 1, ci: { low: 0.57, high: 1 } };
  const verified = { id: 'v', verify: { checks: [{ kind: 'dirExists', path: 'C:\\x' }] } };
  const bare = { id: 'u', verifyAbsentReason: '内存态,谓词域不可达' };
  assert.equal(battery.capUnverifiableVerdict(detPass, verified), detPass); // 有 E2 核查 ⇒ 原判原样(同一引用)
  const capped = battery.capUnverifiableVerdict(detPass, bare);
  assert.equal(capped.verdict, 'self-reported-pass');
  assert.equal(capped.downgradedFrom, 'deterministic-pass');
  assert.equal(capped.e2Absent, true);
  assert.equal(capped.verifyAbsentReason, '内存态,谓词域不可达');
  assert.equal(capped.runs, 5); // 统计字段不因降格改动
  const cappedFail = battery.capUnverifiableVerdict({ ...detPass, verdict: 'deterministic-fail', passes: 0, failures: 3, pHat: 0 }, bare);
  assert.equal(cappedFail.verdict, 'self-reported-fail'); // 失败侧保守(不放行),降格只为命名诚实
  assert.equal(battery.capUnverifiableVerdict({ ...detPass, verdict: 'flaky' }, bare).verdict, 'flaky'); // flaky 不降格
});

test('ΠΑΝ-99: buildE2Coverage 显性化盲区(哪些任务 verify=null 仅自报,缺因如实透传)', () => {
  const cov = battery.buildE2Coverage([
    { id: 'v', verify: { checks: [{ kind: 'dirExists', path: 'C:\\x' }] } },
    { id: 'u1', verifyAbsentReason: '插件内存态' },
    { id: 'u2' }, // 未登记缺因
  ]);
  assert.equal(cov.schema, 'w2bench-e2-coverage/1');
  assert.equal(cov.tasksTotal, 3);
  assert.deepEqual(cov.verified.ids, ['v']);
  assert.equal(cov.unverifiable.count, 2);
  assert.equal(cov.unverifiable.tasks[0].reason, '插件内存态'); // 已登记缺因透传
  assert.equal(cov.unverifiable.tasks[1].reason, null);          // 未登记 ⇒ null(如实,不编造)
  assert.ok(Math.abs(cov.coverage - 1 / 3) < 1e-4);
});

test('ΠΑΝ-99: suite-4.json 的 8 个无 verify 任务全部登记了缺 E2 原因', () => {
  const benchDir = fileURLToPath(new URL('../bench/', import.meta.url));
  const suite4 = JSON.parse(readFileSync(path.join(benchDir, 'suite-4.json'), 'utf8'));
  const tasks: any[] = Array.isArray(suite4) ? suite4 : suite4.tasks;
  const bare = tasks.filter((t) => !t.verify);
  assert.equal(bare.length, 8); // C2-6 M-6 的 8/26 盲区,现全部显性登记
  for (const t of bare) {
    assert.ok(typeof t.verifyAbsentReason === 'string' && t.verifyAbsentReason.length > 0, `${t.id} 未登记 verifyAbsentReason`);
  }
});
