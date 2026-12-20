import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import {
  appendOdpWorkedExampleSlide,
  extractOdpWorkedExampleTemplate,
  instantiateOdpWorkedExample,
  OdpWorkedExampleTemplateError,
  OdpWorkedExampleInstantiationError,
} from '../src/autonomy/odpWorkedExample.ts';
import { openOfficePackage } from '../src/autonomy/officePackage.ts';

type Entry = { name: string; data: string | Buffer; stored?: boolean; checksum?: number };

function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const plain = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const method = entry.stored ? 0 : 8;
    const compressed = entry.stored ? plain : deflateRawSync(plain);
    const checksum = entry.checksum ?? crc32(plain);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(plain.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + compressed.length;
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

const ODP_MIMETYPE = 'application/vnd.oasis.opendocument.presentation';

function contentXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.3">
  <office:master-styles>
    <style:master-page style:name="Default 1" style:page-layout-name="PM1"/>
    <style:master-page style:name="Brand" style:page-layout-name="PM2"/>
  </office:master-styles>
  <office:presentation>
    <draw:page draw:name="Slide 1" draw:master-page-name="Default 1" draw:style-name="dp1">
      <draw:frame draw:style-name="fr1" text:anchor-type="page"><draw:text-box><text:p text:style-name="P1">Quarterly <text:span text:style-name="S1">Report</text:span></text:p></draw:text-box></draw:frame>
    </draw:page>
    <draw:page draw:name="Slide 2" draw:master-page-name="Default 1" draw:style-name="dp2">
      <draw:frame draw:style-name="fr1" text:anchor-type="page"><draw:text-box><text:p text:style-name="P1">Draft Draft</text:p></draw:text-box></draw:frame>
    </draw:page>
  </office:presentation>
</office:document-content>`;
}

function stylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.3">
  <office:styles>
    <style:style style:name="P1" style:family="paragraph"><style:text-properties fo:font-family="Contoso Sans" fo:font-size="18pt" fo:color="#112233"/></style:style>
    <style:style style:name="S1" style:family="text"><style:text-properties fo:font-family="Contoso Sans" fo:font-weight="bold"/></style:style>
    <style:style style:name="dp1" style:family="drawing-page"><style:drawing-page-properties fo:background-color="#A1B2C3"/></style:style>
    <style:style style:name="dp2" style:family="drawing-page"><style:drawing-page-properties fo:background-color="#A1B2C3"/></style:style>
    <style:page-layout style:name="PM1"><style:page-layout-properties fo:page-width="28cm" fo:page-height="15.77cm"/></style:page-layout>
    <style:page-layout style:name="PM2"><style:page-layout-properties fo:page-width="28cm" fo:page-height="15.77cm"/></style:page-layout>
  </office:styles>
</office:document-styles>`;
}

function manifestXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="${ODP_MIMETYPE}"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
  <manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`;
}

function fixture(overrides: Record<string, string | Entry> = {}): { bytes: Buffer; parts: Map<string, Buffer> } {
  const source: Record<string, string> = {
    mimetype: ODP_MIMETYPE,
    'content.xml': contentXml(),
    'styles.xml': stylesXml(),
    'META-INF/manifest.xml': manifestXml(),
  };
  for (const [name, value] of Object.entries(overrides)) {
    if (typeof value === 'string') source[name] = value;
  }
  const entries: Entry[] = [
    ...Object.entries(source).map(([name, data]) => ({ name, data, stored: name === 'mimetype' })),
    ...Object.entries(overrides).filter((entry): entry is [string, Entry] => typeof entry[1] !== 'string').map(([, entry]) => entry),
  ];
  return { bytes: zip(entries), parts: new Map(entries.map(({ name, data }) => [name.toLowerCase(), Buffer.from(data)])) };
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

test('ODP 已完成工作提取母版、布局、字体、颜色、样式与逐部件哈希', async () => {
  const { bytes, parts } = fixture();
  const result = await extractOdpWorkedExampleTemplate(bytes, { source: 'quarterly-report.odp' });
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.source, 'quarterly-report.odp');
  assert.equal(result.automaticApplication, false);
  assert.deepEqual(result.masterPages.map(page => page.name), ['Default 1', 'Brand']);
  assert.deepEqual(result.fonts, ['Contoso Sans']);
  assert.deepEqual(result.colors, ['#112233', '#A1B2C3']);
  assert.equal(result.slides.length, 2);
  assert.equal(result.slides[0]!.name, 'Slide 1');
  assert.equal(result.slides[0]!.masterPageName, 'Default 1');
  assert.deepEqual(result.slides[0]!.paragraphs, ['Quarterly Report']);
  assert.equal(result.parts.length, 4);
  assert.equal(result.parts.find(part => part.part === 'content.xml')!.sha256, sha256(parts.get('content.xml')!));
});

test('ODP 实例化跨 run 替换文本并保留样式、母版与未改部件', async () => {
  const { bytes, parts } = fixture();
  const result = await instantiateOdpWorkedExample(bytes, {
    source: 'annual-review.odp',
    replacements: [{ from: 'Quarterly Report', to: 'Annual Review & <Outlook>' }],
  });
  const content = openOfficePackage(result.bytes).read('content.xml')!.toString();
  assert.match(content, /Annual Review &amp; &lt;Outlook&gt;/);
  assert.match(content, /text:style-name="S1"/);
  assert.match(content, /draw:master-page-name="Default 1"/);
  assert.deepEqual(openOfficePackage(result.bytes).read('styles.xml'), parts.get('styles.xml'));
  assert.equal(result.replacements[0]!.occurrences, 1);
  assert.equal(result.unchangedPartCount, 3);
  assert.equal(result.changedParts[0]!.part, 'content.xml');
});

test('ODP 实例化默认拒绝歧义匹配并支持 all 与幻灯片作用域', async () => {
  const { bytes } = fixture();
  await assert.rejects(instantiateOdpWorkedExample(bytes, {
    replacements: [{ from: 'Draft', to: 'Review' }],
  }), error => error instanceof OdpWorkedExampleInstantiationError && error.kind === 'ambiguous-match');
  const result = await instantiateOdpWorkedExample(bytes, {
    replacements: [{ from: 'Draft', to: 'Review', all: true, slide: 2 }],
  });
  const content = openOfficePackage(result.bytes).read('content.xml')!.toString();
  assert.match(content, /Review Review/);
  assert.deepEqual(result.replacements, [{ from: 'Draft', occurrences: 2, slides: ['Slide 2'] }]);
});

test('ODP 输入、XML 与选项边界 fail-closed', async () => {
  const { bytes } = fixture();
  await assert.rejects(extractOdpWorkedExampleTemplate(fixture({ mimetype: 'application/vnd.oasis.opendocument.presentatioX' }).bytes), error =>
    error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-package');
  await assert.rejects(extractOdpWorkedExampleTemplate(fixture({ 'META-INF/manifest.xml': manifestXml().replace(`manifest:media-type="${ODP_MIMETYPE}"`, 'manifest:media-type="application/vnd.oasis.opendocument.presentatioX"') }).bytes), error =>
    error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-package');
  await assert.rejects(extractOdpWorkedExampleTemplate(fixture({ 'content.xml': '<!DOCTYPE office:document-content><office:document-content/>' }).bytes), error =>
    error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-xml');
  await assert.rejects(instantiateOdpWorkedExample(bytes, { replacements: [{ from: 'missing', to: 'x' }] }), error =>
    error instanceof OdpWorkedExampleInstantiationError && error.kind === 'match-not-found');
  await assert.rejects(instantiateOdpWorkedExample(bytes, { replacements: [{ from: 'x', to: 'bad\ufffftext' }] }), error =>
    error instanceof OdpWorkedExampleInstantiationError && error.kind === 'invalid-options');
});

test('ODP 实例化按顺序应用规则并处理实体与 non-BMP 边界', async () => {
  const { bytes } = fixture({ 'content.xml': contentXml().replace('Draft Draft', 'Draft &amp; Draft 😀') });
  const result = await instantiateOdpWorkedExample(bytes, {
    replacements: [
      { from: 'Draft', to: 'Review', all: true, slide: 2 },
      { from: 'Review & Review', to: 'Final' },
    ],
  });
  const content = openOfficePackage(result.bytes).read('content.xml')!.toString();
  assert.match(content, /Final 😀/);
  assert.doesNotMatch(content, /Draft|Review/);
  assert.deepEqual(result.replacements, [
    { from: 'Draft', occurrences: 2, slides: ['Slide 2'] },
    { from: 'Review & Review', occurrences: 1, slides: ['Slide 2'] },
  ]);
});

test('ODP 实例化保留 text:s、tab 与换行边界之外的文本', async () => {
  const custom = contentXml().replace(
    '<text:p text:style-name="P1">Draft Draft</text:p>',
    '<text:p text:style-name="P1">Hello<text:s text:c="3"/>World<text:tab/><text:line-break/>End</text:p>',
  );
  const { bytes } = fixture({ 'content.xml': custom });
  const extracted = await extractOdpWorkedExampleTemplate(bytes);
  assert.deepEqual(extracted.slides[1]!.paragraphs, ['Hello   World\t\nEnd']);
  const result = await instantiateOdpWorkedExample(bytes, {
    replacements: [{ from: '  W', to: ' X' }],
  });
  const content = openOfficePackage(result.bytes).read('content.xml')!.toString();
  assert.match(content, /Hello X orld/);
  assert.match(content, /<text:tab\/>/);
  assert.match(content, /<text:line-break\/>/);
});

test('ODP 输出保持 mimetype 首项 stored、部件顺序与确定性', async () => {
  const { bytes, parts } = fixture();
  const first = await instantiateOdpWorkedExample(bytes, { replacements: [{ from: 'Quarterly Report', to: 'Annual Report' }] });
  const second = await instantiateOdpWorkedExample(bytes, { replacements: [{ from: 'Quarterly Report', to: 'Annual Report' }] });
  assert.deepEqual(first.bytes, second.bytes);
  assert.equal(first.bytes.readUInt16LE(8), 0);
  assert.equal(first.bytes.subarray(30, 38).toString(), 'mimetype');
  assert.equal(first.bytes.subarray(38, 38 + ODP_MIMETYPE.length).toString(), ODP_MIMETYPE);
  const sourceEntries = openOfficePackage(bytes).entries().map(entry => entry.name);
  const outputEntries = openOfficePackage(first.bytes).entries().map(entry => entry.name);
  assert.deepEqual(outputEntries, sourceEntries);
  assert.deepEqual(openOfficePackage(first.bytes).read('styles.xml'), parts.get('styles.xml'));
  assert.deepEqual(openOfficePackage(first.bytes).read('META-INF/manifest.xml'), parts.get('meta-inf/manifest.xml'));
});

test('ODP 拒绝压缩 mimetype、错误部件顺序、重复项与悬空引用', async () => {
  const compressedMimetype = zip([
    { name: 'mimetype', data: ODP_MIMETYPE },
    { name: 'content.xml', data: contentXml() },
    { name: 'styles.xml', data: stylesXml() },
    { name: 'META-INF/manifest.xml', data: manifestXml() },
  ]);
  await assert.rejects(extractOdpWorkedExampleTemplate(compressedMimetype), error =>
    error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-package');
  const wrongOrder = zip([
    { name: 'content.xml', data: contentXml() },
    { name: 'mimetype', data: ODP_MIMETYPE, stored: true },
    { name: 'styles.xml', data: stylesXml() },
    { name: 'META-INF/manifest.xml', data: manifestXml() },
  ]);
  await assert.rejects(extractOdpWorkedExampleTemplate(wrongOrder), error =>
    error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-package');
  await assert.rejects(extractOdpWorkedExampleTemplate(fixture({ duplicate: { name: 'CONTENT.XML', data: contentXml() } }).bytes), error =>
    error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-package');
  await assert.rejects(extractOdpWorkedExampleTemplate(fixture({ 'content.xml': contentXml().replace('draw:master-page-name="Default 1"', 'draw:master-page-name="Missing"') }).bytes), error =>
    error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-presentation');
});

test('ODP 按命名空间 URI 解析任意前缀并拒绝扩展名冲突', async () => {
  const alternate = contentXml()
    .replaceAll('xmlns:office=', 'xmlns:o=')
    .replace(/\boffice:(?=[A-Za-z])/g, 'o:')
    .replaceAll('xmlns:style=', 'xmlns:s=')
    .replace(/\bstyle:(?=[A-Za-z])/g, 's:')
    .replaceAll('xmlns:text=', 'xmlns:t=')
    .replace(/\btext:(?=[A-Za-z])/g, 't:')
    .replaceAll('xmlns:draw=', 'xmlns:d=')
    .replace(/\bdraw:(?=[A-Za-z])/g, 'd:')
    .replaceAll('xmlns:fo=', 'xmlns:f=')
    .replace(/\bfo:(?=[A-Za-z])/g, 'f:');
  const extracted = await extractOdpWorkedExampleTemplate(fixture({ 'content.xml': alternate }).bytes);
  assert.deepEqual(extracted.slides[0]!.paragraphs, ['Quarterly Report']);
  assert.equal(extracted.slides[0]!.masterPageName, 'Default 1');
  await assert.rejects(extractOdpWorkedExampleTemplate(fixture({
    'content.xml': alternate
      .replace('<o:presentation>', '<o:presentation xmlns:other="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0">')
      .replace('<d:page d:name="Slide 1"', '<d:page other:name="Slide 1" d:name="Slide 1"'),
  }).bytes), error => error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-xml');
  const spoofed = await extractOdpWorkedExampleTemplate(fixture({
    'content.xml': contentXml()
      .replace('xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"', 'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fake="urn:example:not-odf"')
      .replace('<draw:page draw:name="Slide 1"', '<draw:page fake:name="Forged" draw:name="Slide 1"'),
  }).bytes);
  assert.equal(spoofed.slides[0]!.name, 'Slide 1');

  await assert.rejects(extractOdpWorkedExampleTemplate(fixture({
    'content.xml': contentXml().replaceAll('draw:page', 'missing:page'),
  }).bytes), error => error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-xml');
  await assert.rejects(extractOdpWorkedExampleTemplate(fixture({
    'content.xml': contentXml().replace('<draw:page draw:name="Slide 1"', '<draw:page missing:name="Slide 1"'),
  }).bytes), error => error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-xml');
  await assert.rejects(extractOdpWorkedExampleTemplate(fixture({
    'content.xml': contentXml().replaceAll('draw:page', 'draw:bad:page'),
  }).bytes), error => error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-xml');
  await assert.rejects(extractOdpWorkedExampleTemplate(fixture({
    'content.xml': contentXml()
      .replace('<draw:page draw:name="Slide 1"', '<draw:page xmlns:empty="" draw:name="Slide 1"'),
  }).bytes), error => error instanceof OdpWorkedExampleTemplateError && error.kind === 'invalid-xml');
  const xmlLanguage = await extractOdpWorkedExampleTemplate(fixture({
    'content.xml': contentXml().replace('<draw:page draw:name="Slide 1"', '<draw:page xml:lang="en-US" draw:name="Slide 1"'),
  }).bytes);
  assert.equal(xmlLanguage.slides[0]!.name, 'Slide 1');
});

test('ODP 选项边界与根公共 API fail-closed', async () => {
  const { bytes } = fixture();
  await assert.rejects(instantiateOdpWorkedExample(bytes, { replacements: [{ from: 'Draft', to: 'x' }, { from: 'Draft', to: 'y' }] }), error =>
    error instanceof OdpWorkedExampleInstantiationError && error.kind === 'invalid-options');
  await assert.rejects(instantiateOdpWorkedExample(bytes, { replacements: [{ from: 'Draft', to: 'x', slide: 3 }] }), error =>
    error instanceof OdpWorkedExampleInstantiationError && error.kind === 'invalid-options');
  await assert.rejects(instantiateOdpWorkedExample(bytes, { replacements: [{ from: 'Quarterly', to: 'x' }], maxOutputBytes: 1 }), error =>
    error instanceof OdpWorkedExampleInstantiationError && error.kind === 'output-limit');
  await assert.rejects(instantiateOdpWorkedExample(bytes, { replacements: [], unknown: true } as never), error =>
    error instanceof OdpWorkedExampleInstantiationError && error.kind === 'invalid-options');
  const root = await import('../src/index.ts');
  assert.equal(typeof root.extractOdpWorkedExampleTemplate, 'function');
  assert.equal(typeof root.instantiateOdpWorkedExample, 'function');
  assert.equal(typeof root.appendOdpWorkedExampleSlide, 'function');
  assert.equal(typeof root.OdpWorkedExampleTemplateError, 'function');
  assert.equal(typeof root.OdpWorkedExampleInstantiationError, 'function');
});

test('ODP 从既有页合成新幻灯片并保留样式与未改部件', async () => {
  const { bytes, parts } = fixture();
  const options = {
    source: 'annual-review.odp',
    templateSlide: 1,
    slideName: 'Annual Report',
    replacements: [{ from: 'Quarterly Report', to: 'Annual Review & <Outlook>' }],
  } as const;
  const result = await appendOdpWorkedExampleSlide(bytes, options);
  const repeated = await appendOdpWorkedExampleSlide(bytes, options);
  assert.deepEqual(result.bytes, repeated.bytes);
  const extracted = await extractOdpWorkedExampleTemplate(result.bytes);
  assert.equal(extracted.package.slideCount, 3);
  assert.deepEqual(extracted.slides.map(slide => slide.name), ['Slide 1', 'Slide 2', 'Annual Report']);
  assert.deepEqual(extracted.slides[0]!.paragraphs, ['Quarterly Report']);
  assert.deepEqual(extracted.slides[2]!.paragraphs, ['Annual Review & <Outlook>']);
  assert.equal(extracted.slides[2]!.masterPageName, 'Default 1');
  assert.equal(extracted.slides[2]!.styleName, 'dp1');
  assert.equal(result.slide.index, 3);
  assert.equal(result.slide.templateSlide, 1);
  assert.deepEqual(result.replacements, [{ from: 'Quarterly Report', occurrences: 1, slides: ['Annual Report'] }]);
  assert.deepEqual(openOfficePackage(result.bytes).read('styles.xml'), parts.get('styles.xml'));
  assert.deepEqual(openOfficePackage(result.bytes).read('META-INF/manifest.xml'), parts.get('meta-inf/manifest.xml'));
  assert.equal(result.unchangedPartCount, 3);
  assert.deepEqual(result.changedParts.map(part => part.part), ['content.xml']);
});

test('ODP 新幻灯片名称唯一且模板页边界 fail-closed', async () => {
  const { bytes } = fixture();
  const generated = await appendOdpWorkedExampleSlide(bytes, { templateSlide: 1 });
  assert.equal((await extractOdpWorkedExampleTemplate(generated.bytes)).slides[2]!.name, 'Slide 1 Copy');
  await assert.rejects(appendOdpWorkedExampleSlide(bytes, { templateSlide: 1, slideName: 'Slide 2' }), error =>
    error instanceof OdpWorkedExampleInstantiationError && error.kind === 'invalid-options');
  for (const templateSlide of [0, 3]) {
    await assert.rejects(appendOdpWorkedExampleSlide(bytes, { templateSlide }), error =>
      error instanceof OdpWorkedExampleInstantiationError && error.kind === 'invalid-options');
  }
});

test('ODP 克隆页重映射 draw/xml ID，源页与既有 ID 不变', async () => {
  const custom = contentXml()
    .replace('<draw:page draw:name="Slide 1"', '<draw:page xml:id="page-source" draw:id="dsh-slide-3-1" draw:name="Slide 1"')
    .replace('<draw:frame draw:style-name="fr1"', '<draw:frame xml:id="shape-source" draw:id="frame-source" draw:style-name="fr1"');
  const { bytes } = fixture({ 'content.xml': custom });
  const result = await appendOdpWorkedExampleSlide(bytes, {
    templateSlide: 1,
    slideName: 'Cloned',
    replacements: [{ from: 'Quarterly Report', to: 'Annual Report' }],
  });
  const content = openOfficePackage(result.bytes).read('content.xml')!.toString();
  const extracted = await extractOdpWorkedExampleTemplate(result.bytes);
  assert.deepEqual(extracted.slides[0]!.paragraphs, ['Quarterly Report']);
  assert.deepEqual(extracted.slides[2]!.paragraphs, ['Annual Report']);
  assert.match(content, /xml:id="page-source"/);
  assert.match(content, /draw:id="dsh-slide-3-1"/);
  assert.equal(content.match(/draw:id="dsh-slide-3-1"/g)!.length, 1);
  assert.match(content, /xml:id="dsh-slide-3-1"/);
  assert.match(content, /draw:id="dsh-slide-3-2"/);
  assert.match(content, /xml:id="dsh-slide-3-3"/);
  assert.match(content, /draw:id="dsh-slide-3-4"/);
  assert.doesNotMatch(content, /xml:id="page-source"[^>]*draw:name="Cloned"/);
});

test('ODP 精确克隆只允许新页替换并拒绝歧义与输出超限', async () => {
  const { bytes } = fixture();
  const cloned = await appendOdpWorkedExampleSlide(bytes, { templateSlide: 1 });
  const clonedSlides = (await extractOdpWorkedExampleTemplate(cloned.bytes)).slides;
  assert.deepEqual(clonedSlides[2]!.paragraphs, clonedSlides[0]!.paragraphs);
  assert.deepEqual(cloned.replacements, []);
  await assert.rejects(appendOdpWorkedExampleSlide(bytes, { templateSlide: 2, replacements: [{ from: 'Draft', to: 'Review' }] }), error =>
    error instanceof OdpWorkedExampleInstantiationError && error.kind === 'ambiguous-match');
  const replaced = await appendOdpWorkedExampleSlide(bytes, {
    templateSlide: 2,
    replacements: [{ from: 'Draft', to: 'Review', all: true }],
  });
  const slides = (await extractOdpWorkedExampleTemplate(replaced.bytes)).slides;
  assert.deepEqual(slides[1]!.paragraphs, ['Draft Draft']);
  assert.deepEqual(slides[2]!.paragraphs, ['Review Review']);
  await assert.rejects(appendOdpWorkedExampleSlide(bytes, { templateSlide: 1, maxOutputBytes: 1 }), error =>
    error instanceof OdpWorkedExampleInstantiationError && error.kind === 'output-limit');
});

test('ODP 达到 128 页后拒绝继续追加', async () => {
  const pages = Array.from({ length: 128 }, (_, index) =>
    `<draw:page draw:name="Slide ${index + 1}" draw:master-page-name="Default 1" draw:style-name="dp1"><draw:frame draw:style-name="fr1" text:anchor-type="page"><draw:text-box><text:p text:style-name="P1">Page ${index + 1}</text:p></draw:text-box></draw:frame></draw:page>`).join('\n');
  const { bytes } = fixture({ 'content.xml': contentXml().replace(/<draw:page[\s\S]*?<\/draw:page>\s*<draw:page[\s\S]*?<\/draw:page>/, pages) });
  assert.equal((await extractOdpWorkedExampleTemplate(bytes)).slides.length, 128);
  await assert.rejects(appendOdpWorkedExampleSlide(bytes, { templateSlide: 1 }), error =>
    error instanceof OdpWorkedExampleInstantiationError && error.kind === 'output-limit');
});
