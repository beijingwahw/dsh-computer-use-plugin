import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import type { Config } from '../src/config.ts';
import { resolveFinalStateObserver } from '../src/autonomy/finalStateObserver.ts';
import { appendOdpWorkedExampleSlide } from '../src/autonomy/odpWorkedExample.ts';

const GOAL = '生成季度报告';
const CRITERION = '报告已保存';
type ZipInput = {
  name: string;
  data: string | Buffer;
  method?: number;
  flags?: number;
  checksum?: number;
  uncompressedSize?: number;
  extra?: Buffer;
  comment?: string;
  localMethod?: number;
  localChecksum?: number;
  localCompressedSize?: number;
  localSize?: number;
};

function zip(entries: ZipInput[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const plain = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const method = entry.method ?? 8;
    const compressed = method === 8 ? deflateRawSync(plain) : plain;
    const flags = entry.flags ?? 0x800;
    const checksum = entry.checksum ?? crc32(plain);
    const size = entry.uncompressedSize ?? plain.length;
    const extra = entry.extra ?? Buffer.alloc(0);
    const comment = Buffer.from(entry.comment ?? '', 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(entry.localMethod ?? method, 8);
    local.writeUInt32LE(entry.localChecksum ?? checksum, 14);
    local.writeUInt32LE(entry.localCompressedSize ?? compressed.length, 18);
    local.writeUInt32LE(entry.localSize ?? size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    locals.push(local, name, extra, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt16LE(comment.length, 32);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name, extra, comment);
    offset += local.length + name.length + extra.length + compressed.length;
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

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-office-observer-'));
  dirs.push(dir);
  return dir;
}

async function observe(path: string, extra: Record<string, unknown> = {}) {
  const file = join(tempDir(), 'checks.json');
  writeFileSync(file, JSON.stringify({
    version: 1,
    tasks: [{
      goal: GOAL,
      successCriteria: [CRITERION],
      checks: [{ kind: 'officeTextContains', path, contains: 'quarterly report', ...extra }],
    }],
  }));
  const config = { finalStateChecksPath: file } as Config;
  return resolveFinalStateObserver(config, undefined)!({
    goal: GOAL,
    successCriteria: [CRITERION],
    specRevision: null,
    observedAt: 1,
  });
}

function officePackage(name: string, entries: ZipInput[]): ZipInput[] {
  const extension = name.slice(name.lastIndexOf('.')).toLowerCase();
  const main = extension === '.docx' ? 'word/document.xml'
    : extension === '.pptx' ? 'ppt/presentation.xml'
      : 'xl/workbook.xml';
  const contentType = extension === '.docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
    : extension === '.pptx' ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
  const packaged: ZipInput[] = [];
  if (!entries.some(entry => entry.name === '[Content_Types].xml')) {
    packaged.push({
      name: '[Content_Types].xml',
      data: `<Types xmlns="urn:content-types"><Override PartName="/${main}" ContentType="${contentType}"/></Types>`,
    });
  }
  if (!entries.some(entry => entry.name === '_rels/.rels')) {
    packaged.push({
      name: '_rels/.rels',
      data: `<Relationships xmlns="urn:relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${main}"/></Relationships>`,
    });
  }
  if (extension === '.pptx' && !entries.some(entry => entry.name === 'ppt/_rels/presentation.xml.rels')) {
    const slides = entries.filter(entry => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.name));
    packaged.push({
      name: 'ppt/_rels/presentation.xml.rels',
      data: `<Relationships xmlns="urn:relationships">${slides.map((entry, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/${entry.name.match(/slide\d+/i)?.[0]}.xml"/>`).join('')}</Relationships>`,
    });
  }
  return [...packaged, ...entries];
}

function office(name: string, entries: ZipInput[], raw = false): string {
  const path = join(tempDir(), name);
  writeFileSync(path, zip(raw ? entries : officePackage(name, entries)));
  return path;
}

const DOCX = '<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>Quarterly &amp; Annual </w:t></w:r><w:r><w:t>Report _x0041_</w:t></w:r></w:p></w:body></w:document>';
const PPTX = '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><a:p><a:r><a:t>Quarterly Report</a:t></a:r></a:p></p:spTree></p:cSld></p:sld>';
const SHARED = '<sst xmlns="urn:s"><si><t>Quarterly </t></si><si><r><t>Rep</t></r><r><t>ort</t></r></si></sst>';
const WORKBOOK = '<workbook xmlns="urn:w" xmlns:r="urn:r"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>';
const RELS = '<Relationships xmlns="urn:r"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>';
const SHEET = '<worksheet xmlns="urn:w"><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row></sheetData></worksheet>';

function xlsx(overrides: Partial<Record<'shared' | 'workbook' | 'rels' | 'sheet', string>> = {}): string {
  return office('report.xlsx', [
    { name: 'xl/sharedStrings.xml', data: overrides.shared ?? SHARED },
    { name: 'xl/workbook.xml', data: overrides.workbook ?? WORKBOOK },
    { name: 'xl/_rels/workbook.xml.rels', data: overrides.rels ?? RELS },
    { name: 'xl/worksheets/sheet1.xml', data: overrides.sheet ?? SHEET },
  ]);
}

const ODP_MIMETYPE = 'application/vnd.oasis.opendocument.presentation';
const ODP_CONTENT = '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"><office:presentation><draw:page draw:name="Slide 1"><draw:frame><draw:text-box><text:p>Quarterly <text:span>Report</text:span><text:s text:c="2"/><text:tab/>A&amp;B 😀<text:line-break/>Outlook</text:p></draw:text-box></draw:frame></draw:page><draw:page draw:name="Slide 2"><draw:frame><draw:text-box><text:p>Annual Review</text:p></draw:text-box></draw:frame></draw:page><draw:page draw:name="Slide 3"><draw:frame><draw:text-box><text:p>Budget &amp; Forecast</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:document-content>';
const ODP_STYLES = '<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"/>';
const ODP_MANIFEST = '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.presentation"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="application/vnd.oasis.opendocument.presentation+xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="application/vnd.oasis.opendocument.presentation+xml"/></manifest:manifest>';

interface OdpOverrides {
  content?: string;
  styles?: string;
  manifest?: string;
  mimetype?: string;
  mimetypeMethod?: number;
  mimetypeExtra?: Buffer;
  first?: string;
  omit?: string;
}

function odpEntries(overrides: OdpOverrides = {}): ZipInput[] {
  const entries: ZipInput[] = [
    { name: 'mimetype', data: overrides.mimetype ?? ODP_MIMETYPE, method: overrides.mimetypeMethod ?? 0, extra: overrides.mimetypeExtra ?? Buffer.alloc(0) },
    { name: 'content.xml', data: overrides.content ?? ODP_CONTENT },
    { name: 'styles.xml', data: overrides.styles ?? ODP_STYLES },
    { name: 'META-INF/manifest.xml', data: overrides.manifest ?? ODP_MANIFEST },
  ].filter(entry => entry.name !== overrides.omit);
  if (overrides.first === 'content.xml') {
    const content = entries.splice(entries.findIndex(entry => entry.name === 'content.xml'), 1)[0]!;
    entries.unshift(content);
  }
  return entries;
}

function odp(overrides: OdpOverrides = {}): string {
  return office('report.odp', odpEntries(overrides), true);
}

test('DOCX 跨 run 文本、XML 实体与 OOXML 转义按逻辑文本命中', async () => {
  const path = office('report.docx', [{ name: 'word/document.xml', data: DOCX }]);
  assert.equal((await observe(path, { contains: 'quarterly & annual report _x0041_' })).status, 'pass');
  assert.equal((await observe(path, { contains: 'annual report' })).status, 'pass');
  assert.equal((await observe(path, { contains: 'not present' })).status, 'fail');
});

test('PPTX 幻灯片文本进入生产终局观察', async () => {
  const path = office('report.pptx', [
    { name: 'ppt/slides/slide1.xml', data: '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>Cover</a:t></a:r></a:p></p:sld>' },
    { name: 'ppt/slides/slide2.xml', data: PPTX },
  ]);
  assert.equal((await observe(path)).status, 'pass');
});

test('XLSX 共享字符串、富文本 run 与工作表关系可消费', async () => {
  const path = xlsx();
  assert.equal((await observe(path, { contains: 'quarterly report' })).status, 'pass');
  assert.equal((await observe(path, { contains: 'quarterly report', sheet: 'Budget' })).status, 'pass');
  assert.equal((await observe(path, { contains: 'quarterly report', sheet: 'Missing' })).status, 'fail');
});

test('ODP 逻辑文本、空白结构与 1-based 幻灯片选择进入生产终局观察', async () => {
  const path = odp();
  const logical = await observe(path, { contains: 'quarterly report  \ta&b 😀\noutlook' });
  assert.equal(logical.status, 'pass', logical.evidence);
  assert.equal((await observe(path, { contains: 'annual review', slide: 2 })).status, 'pass');
  const source = await observe(path, { contains: 'annual review', slide: 1 });
  assert.equal(source.status, 'fail');
  assert.match(source.evidence ?? '', /slide=1/);
  assert.equal((await observe(path, { contains: 'budget & forecast', slide: 3 })).status, 'pass');
  assert.equal((await observe(path, { contains: 'quarterly report', entry: 'content.xml' })).status, 'pass');
  assert.equal((await observe(path, { contains: 'budget & forecast', slide: 4 })).status, 'fail');
  assert.equal((await observe(path, { contains: 'quarterly report', entry: 'styles.xml' })).status, 'fail');
  assert.equal((await observe(path, { contains: 'quarterly report', entry: 'meta.xml' })).status, 'fail');
});

test('ODP 新幻灯片生产输出可由终局观察按新页独立验证', async () => {
  const source = odp();
  const result = await appendOdpWorkedExampleSlide(readFileSync(source), {
    templateSlide: 1,
    slideName: 'Annual Report',
    replacements: [{ from: 'Quarterly Report', to: 'Annual Report' }],
  });
  const output = join(tempDir(), 'annual-review.odp');
  writeFileSync(output, result.bytes);
  assert.equal((await observe(output, { contains: 'annual report', slide: 4 })).status, 'pass');
  assert.equal((await observe(output, { contains: 'annual report', slide: 1 })).status, 'fail');
  assert.equal((await observe(output, { contains: 'quarterly report', slide: 1 })).status, 'pass');
  assert.equal((await observe(output, { contains: 'annual report' })).status, 'pass');
});

test('ODP mimetype、manifest、必需部件与 XML/命名空间约束 fail-closed', async () => {
  const variants: Array<[string, OdpOverrides]> = [
    ['compressed-mimetype.odp', { mimetypeMethod: 8 }],
    ['wrong-mimetype.odp', { mimetype: 'application/vnd.oasis.opendocument.text' }],
    ['mimetype-extra.odp', { mimetypeExtra: Buffer.from([1, 2]) }],
    ['mimetype-not-first.odp', { first: 'content.xml' }],
    ['missing-mimetype.odp', { omit: 'mimetype' }],
    ['missing-content.odp', { omit: 'content.xml' }],
    ['missing-styles.odp', { omit: 'styles.xml' }],
    ['missing-manifest.odp', { omit: 'META-INF/manifest.xml' }],
    ['wrong-root-type.odp', { manifest: ODP_MANIFEST.replace(ODP_MIMETYPE, 'application/vnd.oasis.opendocument.text') }],
    ['missing-content-declaration.odp', { manifest: ODP_MANIFEST.replace('<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="application/vnd.oasis.opendocument.presentation+xml"/>', '') }],
    ['missing-media-type.odp', { manifest: ODP_MANIFEST.replace(' manifest:media-type="application/vnd.oasis.opendocument.presentation+xml"/>', '/>') }],
    ['duplicate-root.odp', { manifest: ODP_MANIFEST.replace('</manifest:manifest>', '<manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.presentation"/></manifest:manifest>') }],
    ['dtd.odp', { content: ODP_CONTENT.replace('<office:presentation>', '<!DOCTYPE office:document-content [<!ENTITY x "Quarterly Report">]><office:presentation>') }],
    ['fake-office-namespace.odp', { content: ODP_CONTENT.replace('xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"', 'xmlns:office="urn:fake-office"') }],
  ];
  for (const [name, overrides] of variants) {
    const result = await observe(odp(overrides), { contains: 'quarterly report' });
    assert.equal(result.status, 'error', `${name}: ${result.evidence ?? ''}`);
  }
  const missing = join(tempDir(), 'missing.odp');
  assert.equal((await observe(missing)).status, 'fail');
});

test('ODP 孤儿文本、宏与注释中的伪 slide 不得获得通过证据', async () => {
  const unrelated = ODP_CONTENT.replace(/Quarterly <text:span>Report<\/text:span>/g, 'Unrelated').replace('Annual Review', 'Unrelated').replace('Budget &amp; Forecast', 'Unrelated');
  const orphan = office('orphan.odp', [
    ...odpEntries({ content: unrelated }),
    { name: 'meta.xml', data: '<meta:document-meta xmlns:meta="urn:fake"><text:p xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">Quarterly Report</text:p></meta:document-meta>' },
  ], true);
  assert.equal((await observe(orphan)).status, 'fail');
  const commented = odp({ content: ODP_CONTENT.replace('<draw:page draw:name="Slide 2"><draw:frame><draw:text-box><text:p>Annual Review</text:p></draw:text-box></draw:frame></draw:page>', '<!--<draw:page draw:name="Slide 2"><draw:frame><draw:text-box><text:p>Annual Review</text:p></draw:text-box></draw:frame></draw:page>-->') });
  assert.equal((await observe(commented, { contains: 'annual review', slide: 2 })).status, 'fail');
  const macro = office('macro.odp', [...odpEntries(), { name: 'word/vbaProject.bin', data: 'macro' }], true);
  assert.equal((await observe(macro)).status, 'error');
});

test('ODP slide 选择器形状、互斥与扩展名归属在配置装载时拒绝', async () => {
  const path = odp();
  for (const slide of [0, -1, 1.5, 129, '2']) {
    const result = await observe(path, { slide });
    assert.equal(result.status, 'error');
  }
  assert.equal((await observe(path, { slide: 2, entry: 'content.xml' })).status, 'error');
  assert.equal((await observe(path, { slide: 2, sheet: 'Budget' })).status, 'error');
  assert.equal((await observe(path, { sheet: 'Budget' })).status, 'error');
  const docx = office('report.docx', [{ name: 'word/document.xml', data: DOCX }]);
  assert.equal((await observe(docx, { slide: 1 })).status, 'error');
});

test('Office 文件缺失为 fail，损坏 ZIP 为 error', async () => {
  const missing = join(tempDir(), 'missing.docx');
  assert.equal((await observe(missing)).status, 'fail');
  const corrupt = join(tempDir(), 'corrupt.docx');
  writeFileSync(corrupt, 'not a zip');
  assert.equal((await observe(corrupt)).status, 'error');
});

test('宏、路径穿越、大小写重复条目、CRC 与压缩方法均 fail-closed', async () => {
  const macro = office('macro.docx', [
    { name: 'word/document.xml', data: DOCX },
    { name: 'word/vbaProject.bin', data: 'macro' },
  ]);
  assert.equal((await observe(macro)).status, 'error');
  const traversal = office('traversal.docx', [{ name: '../word/document.xml', data: DOCX }]);
  assert.equal((await observe(traversal)).status, 'error');
  const duplicate = office('duplicate.docx', [
    { name: 'word/document.xml', data: DOCX },
    { name: 'WORD/document.xml', data: DOCX },
  ]);
  assert.equal((await observe(duplicate)).status, 'error');
  const checksum = office('checksum.docx', [{ name: 'word/document.xml', data: DOCX, checksum: 0 }]);
  assert.equal((await observe(checksum)).status, 'error');
  const method = office('method.docx', [{ name: 'word/document.xml', data: DOCX, method: 99 }]);
  assert.equal((await observe(method)).status, 'error');
});

test('声明超限、DTD/实体与外部工作表关系拒绝装载', async () => {
  const oversized = office('oversized.docx', [{ name: 'word/document.xml', data: DOCX, uncompressedSize: 8_388_609 }]);
  assert.equal((await observe(oversized)).status, 'error');
  const dtd = office('dtd.docx', [{ name: 'word/document.xml', data: '<!DOCTYPE w [<!ENTITY x "Quarterly Report">]><w:document>&x;</w:document>' }]);
  assert.equal((await observe(dtd)).status, 'error');
  const external = xlsx({ rels: '<Relationships xmlns="urn:r"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="https://example.invalid/sheet.xml" TargetMode="External"/></Relationships>' });
  assert.equal((await observe(external)).status, 'error');
});

test('XLSX 未被单元格引用的共享字符串不得伪命中', async () => {
  const path = xlsx({ shared: SHARED.replace('</sst>', '<si><t>Unused Reference</t></si></sst>') });
  assert.equal((await observe(path, { contains: 'unused reference' })).status, 'fail');
  assert.equal((await observe(path, { contains: 'quarterly report' })).status, 'pass');
});

test('越根工作表关系、目录与宏扩展名均不能获得 pass', async () => {
  const traversal = xlsx({ rels: '<Relationships xmlns="urn:r"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="../../outside.xml"/></Relationships>' });
  const escaped = await observe(traversal);
  assert.equal(escaped.status, 'error');
  assert.match(escaped.evidence ?? '', /escapes the package root/);
  const directory = join(tempDir(), 'directory.docx');
  mkdirSync(directory);
  assert.equal((await observe(directory)).status, 'fail');
  const macro = join(tempDir(), 'macro.docm');
  writeFileSync(macro, zip([{ name: 'word/document.xml', data: DOCX }]));
  const unsupported = await observe(macro);
  assert.equal(unsupported.status, 'error');
  assert.match(unsupported.evidence ?? '', /only \.docx, \.xlsx, \.pptx, or \.odp/);
});

test('ZIP32 store、extra/comment 与数值实体按真实布局消费', async () => {
  const path = office('stored.docx', [{
    name: 'word/document.xml',
    method: 0,
    extra: Buffer.from([1, 2, 3, 4]),
    comment: 'central-comment',
    data: '<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>&#65;&#x42;&lt;&gt;&quot;&apos;</w:t></w:r></w:p></w:body></w:document>',
  }]);
  const result = await observe(path, { contains: 'ab<>"\'' });
  assert.equal(result.status, 'pass', result.evidence);
});

test('多磁盘、ZIP64、本地头错配、尾随字节与超包均 fail-closed', async () => {
  const variants: Array<[string, (buffer: Buffer) => void, RegExp]> = [
    ['multidisk.docx', buffer => buffer.writeUInt16LE(1, buffer.length - 18), /multi-disk/],
    ['zip64.docx', buffer => buffer.writeUInt16LE(0xffff, buffer.length - 12), /ZIP64|central directory/],
    ['trailing.docx', buffer => buffer.copy(Buffer.alloc(buffer.length + 1), buffer.length), /end record|trailing/],
  ];
  for (const [name, mutate, evidence] of variants) {
    const buffer = zip([{ name: 'word/document.xml', data: DOCX }]);
    if (name === 'trailing.docx') {
      const extended = Buffer.concat([buffer, Buffer.from([0])]);
      mutate(extended);
      const path = join(tempDir(), name);
      writeFileSync(path, extended);
      const result = await observe(path);
      assert.equal(result.status, 'error');
      assert.match(result.evidence ?? '', evidence);
    } else {
      mutate(buffer);
      const path = join(tempDir(), name);
      writeFileSync(path, buffer);
      const result = await observe(path);
      assert.equal(result.status, 'error');
      assert.match(result.evidence ?? '', evidence);
    }
  }
  const mismatch = office('mismatch.docx', [{ name: 'word/document.xml', data: DOCX, localMethod: 0 }]);
  const mismatchResult = await observe(mismatch);
  assert.equal(mismatchResult.status, 'error');
  assert.match(mismatchResult.evidence ?? '', /headers disagree/);
  const oversized = join(tempDir(), 'oversized-package.docx');
  writeFileSync(oversized, Buffer.alloc(16 * 1024 * 1024 + 1));
  assert.equal((await observe(oversized)).status, 'error');
});

test('XLSX 工作表、关系、单元格类型与共享索引边界具有独立真值', async () => {
  const noSheets = xlsx({ workbook: '<workbook xmlns="urn:w"/>' });
  const noSheetsResult = await observe(noSheets);
  assert.equal(noSheetsResult.status, 'error');
  assert.match(noSheetsResult.evidence ?? '', /no sheets/);
  const missingTarget = xlsx({ rels: '<Relationships xmlns="urn:r"><Relationship Id="rId1"/></Relationships>' });
  assert.equal((await observe(missingTarget)).status, 'error');
  const badIndex = xlsx({ sheet: SHEET.replace('<v>1</v>', '<v>x</v>') });
  assert.equal((await observe(badIndex)).status, 'error');
  const inline = xlsx({ sheet: '<worksheet xmlns="urn:w"><sheetData><row><c r="A1" t="inlineStr"><is><t>Quarterly Report</t></is></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>' });
  assert.equal((await observe(inline, { contains: 'quarterly report 42' })).status, 'pass');
  const valid = xlsx();
  assert.equal((await observe(valid, { contains: 'quarterly report', entry: 'xl/worksheets/sheet1.xml' })).status, 'pass');
  assert.equal((await observe(valid, { contains: 'quarterly report', entry: 'xl/sharedStrings.xml' })).status, 'fail');
});

test('非法扩展名与选择器形状在配置装载时拒绝', async () => {
  const path = office('report.docx', [{ name: 'word/document.xml', data: DOCX }]);
  const unsupported = join(tempDir(), 'report.doc');
  writeFileSync(unsupported, zip([{ name: 'word/document.xml', data: DOCX }]));
  assert.equal((await observe(unsupported)).status, 'error');
  assert.equal((await observe(path, { sheet: 'Budget' })).status, 'error');
  assert.equal((await observe(path, { entry: 'word/document.xml', sheet: 'Budget' })).status, 'error');
  assert.equal((await observe(path, { contains: 'quarterly & annual report', entry: 'word/document.xml' })).status, 'pass');
  assert.equal((await observe(path, { entry: 'word/missing.xml' })).status, 'fail');
});

test('OPC 内容类型与根关系必须绑定预期主部件，缺失或伪绑定均 error', async () => {
  const document = { name: 'word/document.xml', data: DOCX } satisfies ZipInput;
  const contentTypes = '<Types xmlns="urn:content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  const rootRels = '<Relationships xmlns="urn:relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  const bare = join(tempDir(), 'bare.docx');
  writeFileSync(bare, zip([document]));
  assert.equal((await observe(bare, { contains: 'quarterly & annual report' })).status, 'error');
  const variants: Array<[string, ZipInput[]]> = [
    ['missing-content-types.docx', [document, { name: '_rels/.rels', data: rootRels }]],
    ['missing-root-rels.docx', [document, { name: '[Content_Types].xml', data: contentTypes }]],
    ['wrong-main.docx', [document, { name: '_rels/.rels', data: rootRels.replace('Target="word/document.xml"', 'Target="word/orphan.xml"') }]],
    ['external-main.docx', [document, { name: '_rels/.rels', data: rootRels.replace('/>', ' TargetMode="External"/>') }]],
    ['wrong-content-type.docx', [document, { name: '[Content_Types].xml', data: contentTypes.replace('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml', 'application/xml') }]],
    ['duplicate-main.docx', [document, { name: '_rels/.rels', data: rootRels.replace('</Relationships>', '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>') }]],
    ['commented-content-types.docx', [document, { name: '[Content_Types].xml', data: `<!--${contentTypes}-->` }, { name: '_rels/.rels', data: rootRels }]],
    ['commented-root-rels.docx', [document, { name: '[Content_Types].xml', data: contentTypes }, { name: '_rels/.rels', data: `<!--${rootRels}-->` }]],
    ['undeclared-content-type.docx', [document, { name: '[Content_Types].xml', data: '<Types xmlns="urn:content-types"><Default Extension="xml" ContentType="application/xml"/></Types>' }, { name: '_rels/.rels', data: rootRels }]],
    ['missing-content-type-attribute.docx', [document, { name: '[Content_Types].xml', data: '<Types xmlns="urn:content-types"><Override PartName="/word/document.xml"/></Types>' }, { name: '_rels/.rels', data: rootRels }]],
    ['missing-relationship-type.docx', [document, { name: '[Content_Types].xml', data: contentTypes }, { name: '_rels/.rels', data: rootRels.replace(/ Type="[^"]+"/, '') }]],
    ['wrong-relationship-type.docx', [document, { name: '[Content_Types].xml', data: contentTypes }, { name: '_rels/.rels', data: rootRels.replace('/officeDocument"', '/metadata"') }]],
    ['duplicate-relationship-id.docx', [document, { name: '[Content_Types].xml', data: contentTypes }, { name: '_rels/.rels', data: rootRels.replace('</Relationships>', '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata" Target="metadata.xml"/></Relationships>') }]],
  ];
  for (const [name, entries] of variants) {
    const result = await observe(office(name, entries, name.startsWith('missing-')), { contains: 'quarterly & annual report' });
    assert.equal(result.status, 'error', `${name}: ${result.evidence ?? ''}`);
  }
  const absoluteMain = office('absolute-main.docx', [document, { name: '[Content_Types].xml', data: contentTypes }, { name: '_rels/.rels', data: rootRels.replace('Target="word/document.xml"', 'Target="/word/document.xml"') }]);
  assert.equal((await observe(absoluteMain, { contains: 'quarterly & annual report' })).status, 'pass');
  const wrongXlsxMain = office('wrong-xlsx-main.xlsx', [
    { name: 'xl/sharedStrings.xml', data: SHARED },
    { name: 'xl/workbook.xml', data: WORKBOOK },
    { name: 'xl/_rels/workbook.xml.rels', data: RELS },
    { name: 'xl/worksheets/sheet1.xml', data: SHEET },
    { name: '_rels/.rels', data: rootRels.replace('word/document.xml', 'xl/orphan.xml') },
  ]);
  assert.equal((await observe(wrongXlsxMain)).status, 'error');
});

test('DOCX/PPTX 孤儿文本部件不得默认命中或经 entry 绕过主部件关系', async () => {
  const docx = office('orphan-parts.docx', [
    { name: 'word/document.xml', data: '<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>Unrelated</w:t></w:r></w:p></w:body></w:document>' },
    { name: 'word/header1.xml', data: '<w:hdr xmlns:w="urn:w"><w:p><w:r><w:t>Quarterly Report</w:t></w:r></w:p></w:hdr>' },
  ]);
  assert.equal((await observe(docx)).status, 'fail');
  assert.equal((await observe(docx, { entry: 'word/header1.xml' })).status, 'fail');
  const pptx = office('orphan-slide.pptx', [
    { name: 'ppt/presentation.xml', data: '<presentation xmlns:p="urn:p"/>' },
    { name: 'ppt/slides/slide1.xml', data: PPTX.replace('Quarterly Report', 'Unrelated') },
    { name: 'ppt/slides/slide2.xml', data: PPTX },
    { name: 'ppt/_rels/presentation.xml.rels', data: '<Relationships xmlns="urn:r"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>' },
  ]);
  assert.equal((await observe(pptx)).status, 'fail');
  assert.equal((await observe(pptx, { entry: 'ppt/slides/slide2.xml' })).status, 'fail');
});

test('主部件关系可达的 DOCX 页眉与 PPTX 幻灯片可命中，XLSX 关系类型必须真实', async () => {
  const docx = office('reachable-header.docx', [
    { name: 'word/document.xml', data: '<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>Unrelated</w:t></w:r></w:p></w:body></w:document>' },
    { name: 'word/header1.xml', data: '<w:hdr xmlns:w="urn:w"><w:p><w:r><w:t>Quarterly Report</w:t></w:r></w:p></w:hdr>' },
    { name: 'word/_rels/document.xml.rels', data: '<Relationships xmlns="urn:r"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>' },
  ]);
  assert.equal((await observe(docx)).status, 'pass');
  assert.equal((await observe(docx, { entry: 'word/header1.xml' })).status, 'pass');
  const wrongHeaderType = office('wrong-header-type.docx', [
    { name: 'word/document.xml', data: '<w:document xmlns:w="urn:w"><w:body/></w:document>' },
    { name: 'word/header1.xml', data: '<w:hdr xmlns:w="urn:w"><w:p><w:r><w:t>Quarterly Report</w:t></w:r></w:p></w:hdr>' },
    { name: 'word/_rels/document.xml.rels', data: '<Relationships xmlns="urn:r"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="header1.xml"/></Relationships>' },
  ]);
  assert.equal((await observe(wrongHeaderType)).status, 'fail');
  assert.equal((await observe(wrongHeaderType, { entry: 'word/header1.xml' })).status, 'fail');
  const pptx = office('reachable-slides.pptx', [
    { name: 'ppt/presentation.xml', data: '<presentation xmlns:p="urn:p"/>' },
    { name: 'ppt/slides/slide1.xml', data: PPTX.replace('Quarterly Report', 'Unrelated') },
    { name: 'ppt/slides/slide2.xml', data: PPTX },
  ]);
  assert.equal((await observe(pptx)).status, 'pass');
  const wrongType = xlsx({ rels: RELS.replace('Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"', 'Type="urn:not-worksheet"') });
  assert.equal((await observe(wrongType)).status, 'error');
  const wrongSharedType = xlsx({ rels: RELS.replace('Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings"', 'Type="urn:not-sharedStrings"') });
  assert.equal((await observe(wrongSharedType)).status, 'error');
});
