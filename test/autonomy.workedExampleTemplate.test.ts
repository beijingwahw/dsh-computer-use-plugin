import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import {
  extractPptxWorkedExampleTemplate,
  instantiatePptxWorkedExample,
  appendPptxWorkedExampleSlide,
  PptxWorkedExampleTemplateError,
  PptxWorkedExampleInstantiationError,
  type PptxWorkedExampleTemplateOptions,
} from '../src/autonomy/workedExampleTemplate.ts';
import { openOfficePackage } from '../src/autonomy/officePackage.ts';

type Entry = { name: string; data: string | Buffer; checksum?: number };

function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const plain = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const compressed = deflateRawSync(plain);
    const checksum = entry.checksum ?? crc32(plain);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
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
    central.writeUInt16LE(8, 10);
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

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml';

function relationships(values: Array<[string, string, string, string?]>): string {
  return `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${values.map(([id, type, target, mode]) =>
    `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`).join('')}</Relationships>`;
}

function fixture(overrides: Record<string, string | Entry> = {}): { bytes: Buffer; parts: Map<string, Buffer> } {
  const source: Record<string, string> = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="${CONTENT_TYPE}"/></Types>`,
    '_rels/.rels': relationships([['rIdRoot', 'officeDocument', 'ppt/presentation.xml']]),
    'ppt/presentation.xml': '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rIdSlide"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': relationships([
      ['rIdMaster', 'slideMaster', 'slideMasters/slideMaster1.xml'],
      ['rIdSlide', 'slide', 'slides/slide1.xml'],
    ]),
    'ppt/slideMasters/slideMaster1.xml': '<p:sldMaster xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld name="Brand"/><p:sldLayoutIdLst/></p:sldMaster>',
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': relationships([
      ['rIdTheme', 'theme', '../theme/theme1.xml'],
      ['rIdLayout', 'slideLayout', '../slideLayouts/slideLayout1.xml'],
    ]),
    'ppt/slideLayouts/slideLayout1.xml': '<p:sldLayout xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld name="Title and Content"/><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle" idx="1"/></p:nvPr></p:nvSpPr></p:sp></p:spTree></p:sldLayout>',
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': relationships([['rIdMaster', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/theme/theme1.xml': '<a:theme xmlns:a="urn:a"><a:themeElements><a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="111111"/></a:dk1><a:accent1><a:srgbClr val="a1b2c3"/></a:accent1></a:clrScheme><a:fontScheme><a:majorFont><a:latin typeface="Contoso Display"/></a:majorFont><a:minorFont><a:latin typeface="Contoso Text"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>',
    'ppt/slides/slide1.xml': '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:rPr><a:latin typeface="Explicit Sans"/><a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></a:rPr><a:t>Quarterly Report</a:t></a:r></a:p></p:txBody></p:sp><p:sp/></p:spTree></p:cSld></p:sld>',
    'ppt/slides/_rels/slide1.xml.rels': relationships([['rIdLayout', 'slideLayout', '../slideLayouts/slideLayout1.xml']]),
  };
  for (const [name, value] of Object.entries(overrides)) {
    if (typeof value === 'string') source[name] = value;
  }
  const entries: Entry[] = [
    ...Object.entries(source).map(([name, data]) => ({ name, data })),
    ...Object.entries(overrides).filter((entry): entry is [string, Entry] => typeof entry[1] !== 'string').map(([, entry]) => entry),
  ];
  return { bytes: zip(entries), parts: new Map(entries.map(({ name, data }) => [name.toLowerCase(), Buffer.from(data)])) };
}

async function rejectsKind(promise: Promise<unknown>, kind: string): Promise<void> {
  await assert.rejects(promise, error => {
    assert.ok(error instanceof PptxWorkedExampleTemplateError, `unexpected error: ${String(error)}`);
    assert.equal(error.kind, kind);
    return true;
  });
}

test('PPTX 已完成工作提取主题、母版、布局、幻灯片与显式样式证据', async () => {
  const { bytes, parts } = fixture();
  const result = await extractPptxWorkedExampleTemplate(bytes, { source: 'quarterly-report.pptx' });
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.source, 'quarterly-report.pptx');
  assert.equal(result.automaticApplication, false);
  assert.deepEqual(result.package, {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    slideCount: 1,
    masterCount: 1,
    layoutCount: 1,
    themeCount: 1,
    selectedPartCount: 11,
    selectedBytes: [...parts.values()].reduce((sum, part) => sum + part.length, 0),
    truncated: false,
  });
  assert.deepEqual(result.themes, [{
    part: 'ppt/theme/theme1.xml',
    majorFont: 'Contoso Display',
    minorFont: 'Contoso Text',
    colors: [{ name: 'dk1', value: '#111111' }, { name: 'accent1', value: '#A1B2C3' }],
  }]);
  assert.deepEqual(result.masters, [{
    part: 'ppt/slidemasters/slidemaster1.xml', name: 'Brand', themePart: 'ppt/theme/theme1.xml', layoutParts: ['ppt/slidelayouts/slidelayout1.xml'],
  }]);
  assert.deepEqual(result.layouts, [{
    part: 'ppt/slidelayouts/slidelayout1.xml', name: 'Title and Content', masterPart: 'ppt/slidemasters/slidemaster1.xml', placeholders: [{ type: 'ctrTitle', index: 1 }],
  }]);
  assert.deepEqual(result.slides, [{
    part: 'ppt/slides/slide1.xml', layoutPart: 'ppt/slidelayouts/slidelayout1.xml', shapeCount: 2, placeholderTypes: ['title'], explicitFontCount: 1, explicitColorCount: 1,
  }]);
  assert.deepEqual(result.fonts, [
    { typeface: 'Contoso Display', uses: 1, themeRoles: ['major'] },
    { typeface: 'Contoso Text', uses: 1, themeRoles: ['minor'] },
    { typeface: 'Explicit Sans', uses: 1, themeRoles: [] },
  ]);
  assert.deepEqual(result.colors, [
    { value: '#111111', uses: 1, sources: ['theme'] },
    { value: '#A1B2C3', uses: 1, sources: ['theme'] },
    { value: '#FF0000', uses: 1, sources: ['explicit'] },
  ]);
  assert.equal(result.parts.length, 11);
  for (const evidence of result.parts) {
    const plain = parts.get(evidence.part)!;
    assert.equal(evidence.bytes, plain.length);
    assert.equal(evidence.sha256, createHash('sha256').update(plain).digest('hex'));
  }
  assert.deepEqual(result.parts.map(part => part.part), [...parts.keys()].sort((a, b) => a.localeCompare(b)));
});

test('PPTX 多母版主题全部入册且同字体主题角色合并', async () => {
  const { bytes } = fixture({
    'ppt/presentation.xml': '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldMasterIdLst><p:sldMasterId id="1" r:id="rIdMaster"/><p:sldMasterId id="2" r:id="rIdMaster2"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rIdSlide"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': relationships([
      ['rIdMaster', 'slideMaster', 'slideMasters/slideMaster1.xml'],
      ['rIdMaster2', 'slideMaster', 'slideMasters/slideMaster2.xml'],
      ['rIdSlide', 'slide', 'slides/slide1.xml'],
    ]),
    'ppt/slideMasters/slideMaster2.xml': '<p:sldMaster xmlns:p="urn:p"/>',
    'ppt/slideMasters/_rels/slideMaster2.xml.rels': relationships([
      ['rIdTheme', 'theme', '../theme/theme2.xml'],
      ['rIdLayout', 'slideLayout', '../slideLayouts/slideLayout2.xml'],
    ]),
    'ppt/slideLayouts/slideLayout2.xml': '<p:sldLayout xmlns:p="urn:p"/>',
    'ppt/slideLayouts/_rels/slideLayout2.xml.rels': relationships([['rIdMaster', 'slideMaster', '../slideMasters/slideMaster2.xml']]),
    'ppt/theme/theme2.xml': '<a:theme xmlns:a="urn:a"><a:themeElements><a:fontScheme><a:majorFont><a:latin typeface="Contoso Display"/></a:majorFont></a:fontScheme></a:themeElements></a:theme>',
  });
  const result = await extractPptxWorkedExampleTemplate(bytes);
  assert.equal(result.package.themeCount, 2);
  assert.equal(result.masters.length, 2);
  assert.deepEqual(result.fonts.find(font => font.typeface === 'Contoso Display'), { typeface: 'Contoso Display', uses: 2, themeRoles: ['major'] });
});

test('PPTX 输入与选项边界 fail-closed', async () => {
  await rejectsKind(extractPptxWorkedExampleTemplate(new Uint8Array()), 'invalid-input');
  await rejectsKind(extractPptxWorkedExampleTemplate(Buffer.from('not zip')), 'invalid-package');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture().bytes, { maxBytes: 8 }), 'invalid-input');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture().bytes, { maxSelectedParts: 1 }), 'selected-part-limit');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture().bytes, { maxXmlTokens: 1 }), 'xml-token-limit');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture().bytes, { maxFonts: 1 }), 'font-limit');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture().bytes, { maxColors: 1 }), 'color-limit');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture().bytes, { maxSlides: 0 }), 'invalid-options');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture().bytes, { source: ' bad ' }), 'invalid-options');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture().bytes, { unknown: true } as PptxWorkedExampleTemplateOptions), 'invalid-options');
});

test('PPTX 关系图、XML 与部件完整性拒绝伪证据', async () => {
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture({
    '_rels/.rels': relationships([['rIdRoot', 'officeDocument', 'ppt/presentation.xml', 'External']]),
  }).bytes), 'external-relationship');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture({
    '_rels/.rels': relationships([['rIdRoot', 'officeDocument', 'ppt/other.xml']]),
  }).bytes), 'invalid-presentation');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture({
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': relationships([['rIdMaster', 'slideMaster', '../slideMasters/missing.xml']]),
  }).bytes), 'invalid-relationship');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture({
    'ppt/slides/_rels/slide1.xml.rels': relationships([['rIdLayout', 'slideLayout', '../slideLayouts/missing.xml']]),
  }).bytes), 'invalid-relationship');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture({
    'ppt/presentation.xml': '<p:presentation><p:sldMasterIdLst></p:sldMasterIdLst>',
  }).bytes), 'invalid-xml');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture({
    'ppt/presentation.xml': '<!DOCTYPE p:presentation><p:presentation/>',
  }).bytes), 'invalid-xml');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture({
    'ppt/slides/slide1.xml': '<p:sld id="1" id="2"/>',
  }).bytes), 'invalid-xml');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture({
    'ppt/presentation.xml': '<p:presentation/>garbage',
  }).bytes), 'invalid-xml');
  await rejectsKind(extractPptxWorkedExampleTemplate(fixture({
    'ppt/presentation.xml': '<p:presentation/><p:presentation/>',
  }).bytes), 'invalid-xml');
  const corrupt = fixture();
  corrupt.parts.set('ppt/theme/theme1.xml', Buffer.from('changed after checksum'));
  const altered = zip([...corrupt.parts].map(([name, data]) => ({ name, data, checksum: 0 })));
  await rejectsKind(extractPptxWorkedExampleTemplate(altered), 'invalid-package');
});

test('PPTX 样式提取从根公共入口可达且重复调用确定', async () => {
  const api = await import('../src/index.ts');
  assert.equal(api.extractPptxWorkedExampleTemplate, extractPptxWorkedExampleTemplate);
  assert.equal(api.PptxWorkedExampleTemplateError, PptxWorkedExampleTemplateError);
  const { bytes } = fixture();
  assert.deepEqual(await api.extractPptxWorkedExampleTemplate(bytes), await extractPptxWorkedExampleTemplate(bytes));
});

test('PPTX 实例化跨 run 替换文本并保留格式、母版、布局与未改部件', async () => {
  const { bytes, parts } = fixture({
    'ppt/slides/slide1.xml': '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:rPr><a:latin typeface="Explicit Sans"/><a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></a:rPr><a:t>Quarterly </a:t></a:r><a:r><a:rPr b="1"/><a:t>Report</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  });
  const result = await instantiatePptxWorkedExample(bytes, {
    source: 'quarterly-instantiated.pptx',
    replacements: [{ from: 'Quarterly Report', to: 'Annual Review & <Outlook>' }],
  });
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.source, 'quarterly-instantiated.pptx');
  assert.equal(result.package.sourceSha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(result.package.sourceBytes, bytes.length);
  assert.equal(result.package.sha256, createHash('sha256').update(result.bytes).digest('hex'));
  assert.equal(result.package.bytes, result.bytes.length);
  assert.equal(result.package.entryCount, parts.size);
  assert.deepEqual(result.replacements, [{ from: 'Quarterly Report', occurrences: 1, slides: ['ppt/slides/slide1.xml'] }]);
  assert.deepEqual(result.changedParts.map(part => part.part), ['ppt/slides/slide1.xml']);
  assert.equal(result.unchangedPartCount, parts.size - 1);

  const output = openOfficePackage(result.bytes);
  const slide = output.read('ppt/slides/slide1.xml')!.toString();
  assert.match(slide, /<a:t>Annual Review &amp; &lt;Outlook&gt;<\/a:t>/);
  assert.match(slide, /<a:t><\/a:t>/);
  assert.match(slide, /<a:latin typeface="Explicit Sans"\/>/);
  assert.match(slide, /<a:srgbClr val="ff0000"\/>/);
  assert.match(slide, /<a:rPr b="1"\/>/);
  for (const [name, original] of parts) {
    if (name !== 'ppt/slides/slide1.xml') assert.deepEqual(output.read(name), original, name);
  }
  const reextracted = await extractPptxWorkedExampleTemplate(result.bytes);
  assert.equal(reextracted.slides[0]!.explicitFontCount, 1);
  assert.equal(reextracted.slides[0]!.explicitColorCount, 1);
  assert.deepEqual(await instantiatePptxWorkedExample(bytes, {
    source: 'quarterly-instantiated.pptx',
    replacements: [{ from: 'Quarterly Report', to: 'Annual Review & <Outlook>' }],
  }), result);
});

test('PPTX 实例化保留原始部件名并正确处理实体与非 BMP 文本边界', async () => {
  const { bytes } = fixture({
    'Custom/Part.BIN': { name: 'Custom/Part.BIN', data: Buffer.from([0, 1, 2, 255]) },
    'ppt/slides/slide1.xml': '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Revenue </a:t></a:r><a:r><a:t>&amp; Cost</a:t></a:r><a:r><a:t> 😀</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  });
  const result = await instantiatePptxWorkedExample(bytes, {
    replacements: [{ from: 'Revenue & Cost 😀', to: '<Q4>' }],
  });
  const output = openOfficePackage(result.bytes);
  assert.ok(output.entries().some(entry => entry.name === 'Custom/Part.BIN'));
  assert.deepEqual(output.read('Custom/Part.BIN'), Buffer.from([0, 1, 2, 255]));
  const slide = output.read('ppt/slides/slide1.xml')!.toString();
  assert.match(slide, /<a:t>&lt;Q4&gt;<\/a:t>/);
  assert.equal((slide.match(/<a:t><\/a:t>/g) ?? []).length, 2);
});

test('PPTX 实例化默认拒绝歧义匹配，显式 all 才替换全部且可按幻灯片限定', async () => {
  const duplicateSlide = '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Same</a:t></a:r></a:p><a:p><a:r><a:t>Same</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
  const { bytes } = fixture({ 'ppt/slides/slide1.xml': duplicateSlide });
  await assert.rejects(instantiatePptxWorkedExample(bytes, {
    replacements: [{ from: 'Same', to: 'One' }],
  }), error => error instanceof PptxWorkedExampleInstantiationError && error.kind === 'ambiguous-match');
  const result = await instantiatePptxWorkedExample(bytes, {
    replacements: [{ from: 'Same', to: 'All', all: true }],
  });
  const slide = openOfficePackage(result.bytes).read('ppt/slides/slide1.xml')!.toString();
  assert.equal((slide.match(/<a:t>All<\/a:t>/g) ?? []).length, 2);
  assert.deepEqual(result.replacements, [{ from: 'Same', occurrences: 2, slides: ['ppt/slides/slide1.xml'] }]);

  const second = duplicateSlide;
  const twoSlides = fixture({
    'ppt/presentation.xml': '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rIdSlide"/><p:sldId id="257" r:id="rIdSlide2"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': relationships([
      ['rIdMaster', 'slideMaster', 'slideMasters/slideMaster1.xml'],
      ['rIdSlide', 'slide', 'slides/slide1.xml'],
      ['rIdSlide2', 'slide', 'slides/slide2.xml'],
    ]),
    'ppt/slides/slide1.xml': duplicateSlide,
    'ppt/slides/slide2.xml': second,
    'ppt/slides/_rels/slide2.xml.rels': relationships([['rIdLayout', 'slideLayout', '../slideLayouts/slideLayout1.xml']]),
  });
  const scoped = await instantiatePptxWorkedExample(twoSlides.bytes, {
    replacements: [{ from: 'Same', to: 'Scoped', slide: 2, all: true }],
  });
  assert.equal(openOfficePackage(scoped.bytes).read('ppt/slides/slide1.xml')!.toString(), duplicateSlide);
  assert.match(openOfficePackage(scoped.bytes).read('ppt/slides/slide2.xml')!.toString(), /<a:t>Scoped<\/a:t>/);
});

test('PPTX 实例化按顺序应用规则并替换同一 run 内的多处匹配', async () => {
  const { bytes } = fixture({
    'ppt/slides/slide1.xml': '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Draft Draft</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  });
  const result = await instantiatePptxWorkedExample(bytes, {
    replacements: [
      { from: 'Draft', to: 'Review', all: true },
      { from: 'Review Review', to: 'Final' },
    ],
  });
  const slide = openOfficePackage(result.bytes).read('ppt/slides/slide1.xml')!.toString();
  assert.match(slide, /<a:t>Final<\/a:t>/);
  assert.doesNotMatch(slide, /Draft|Review/);
  assert.deepEqual(result.replacements, [
    { from: 'Draft', occurrences: 2, slides: ['ppt/slides/slide1.xml'] },
    { from: 'Review Review', occurrences: 1, slides: ['ppt/slides/slide1.xml'] },
  ]);
});

test('PPTX 实例化对缺失匹配、非法选项与损坏包 fail-closed', async () => {
  const { bytes } = fixture();
  await assert.rejects(instantiatePptxWorkedExample(bytes, {
    replacements: [{ from: 'Missing', to: 'No' }],
  }), error => error instanceof PptxWorkedExampleInstantiationError && error.kind === 'match-not-found');
  await assert.rejects(instantiatePptxWorkedExample(bytes, {
    replacements: [{ from: 'Quarterly Report', to: 'No', slide: 2 }],
  }), error => error instanceof PptxWorkedExampleInstantiationError && error.kind === 'invalid-options');
  await assert.rejects(instantiatePptxWorkedExample(bytes, {
    replacements: [{ from: 'x', to: 'bad\ufffftext' }],
  }), error => error instanceof PptxWorkedExampleInstantiationError && error.kind === 'invalid-options');
  for (const options of [
    { replacements: [] },
    { replacements: [{ from: '', to: 'x' }] },
    { replacements: [{ from: 'x', to: 'bad\u0000text' }] },
    { replacements: [{ from: 'x', to: 'bad\ufffftext' }] },
    { replacements: [{ from: 'Quarterly Report', to: 'x' }, { from: 'Quarterly Report', to: 'y' }] },
    { replacements: [{ from: 'Quarterly Report', to: 'x' }], maxOutputBytes: 1 },
    { replacements: [{ from: 'Quarterly Report', to: 'x' }], unknown: true },
  ]) {
    await assert.rejects(instantiatePptxWorkedExample(bytes, options as never), PptxWorkedExampleInstantiationError);
  }
  await assert.rejects(instantiatePptxWorkedExample(fixture({
    'ppt/slides/slide1.xml': '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Bad &bogus; entity</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  }).bytes, {
    replacements: [{ from: 'Bad', to: 'Good' }],
  }), error => error instanceof PptxWorkedExampleInstantiationError && error.kind === 'invalid-xml');
  await assert.rejects(instantiatePptxWorkedExample(Buffer.from('not zip'), {
    replacements: [{ from: 'x', to: 'y' }],
  }), error => error instanceof PptxWorkedExampleInstantiationError && error.kind === 'invalid-package');
});

test('PPTX 实例化 API 从根公共入口可达', async () => {
  const api = await import('../src/index.ts');
  assert.equal(api.instantiatePptxWorkedExample, instantiatePptxWorkedExample);
  assert.equal(api.PptxWorkedExampleInstantiationError, PptxWorkedExampleInstantiationError);
});

test('PPTX 新增幻灯片克隆样式、媒体与循环关系且只替换新页', async () => {
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
  const { bytes, parts } = fixture({
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="${CONTENT_TYPE}"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/></Types>`,
    'ppt/presentation.xml': '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rIdSlide"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': relationships([
      ['rIdMaster', 'slideMaster', 'slideMasters/slideMaster1.xml'],
      ['rIdSlide', 'slide', 'slides/slide1.xml'],
      ['rIdDshSlide2', 'theme', 'theme/theme1.xml'],
    ]),
    'ppt/slides/_rels/slide1.xml.rels': relationships([
      ['rIdLayout', 'slideLayout', '../slideLayouts/slideLayout1.xml'],
      ['rIdImage', 'image', '../media/image1.png'],
      ['rIdNotes', 'notesSlide', '../notesSlides/notesSlide1.xml'],
    ]),
    'ppt/media/image1.png': { name: 'ppt/media/image1.png', data: image },
    'ppt/notesSlides/notesSlide1.xml': '<p:notes xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree/></p:cSld></p:notes>',
    'ppt/notesSlides/_rels/notesSlide1.xml.rels': relationships([['rIdSlide', 'slide', '../slides/slide1.xml']]),
  });
  const result = await appendPptxWorkedExampleSlide(bytes, {
    source: 'quarterly-with-new-slide.pptx',
    templateSlide: 1,
    slideName: 'Annual Review',
    replacements: [{ from: 'Quarterly Report', to: 'Annual Report & Outlook' }],
  });
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.source, 'quarterly-with-new-slide.pptx');
  assert.deepEqual(result.slide, {
    index: 2,
    part: 'ppt/slides/slide2.xml',
    templateSlide: 1,
    layoutPart: 'ppt/slidelayouts/slidelayout1.xml',
    name: 'Annual Review',
  });
  assert.deepEqual(result.replacements, [{ from: 'Quarterly Report', occurrences: 1, slides: ['ppt/slides/slide2.xml'] }]);
  assert.equal(result.package.sourceSha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(result.package.sha256, createHash('sha256').update(result.bytes).digest('hex'));
  assert.equal(result.package.entryCount, parts.size + 5);
  assert.deepEqual(result.addedParts.map(part => part.part), [
    'ppt/media/image2_dsh2.png',
    'ppt/notesSlides/notesSlide1_dsh2.xml',
    'ppt/notesSlides/_rels/notesSlide1_dsh2.xml.rels',
    'ppt/slides/_rels/slide2.xml.rels',
    'ppt/slides/slide2.xml',
  ]);
  assert.deepEqual(result.changedParts.map(part => part.part), [
    '[content_types].xml',
    'ppt/_rels/presentation.xml.rels',
    'ppt/presentation.xml',
  ]);
  assert.equal(result.unchangedPartCount, parts.size - 3);

  const output = openOfficePackage(result.bytes);
  assert.deepEqual(output.read('ppt/slides/slide1.xml'), parts.get('ppt/slides/slide1.xml'));
  assert.deepEqual(output.read('ppt/media/image1.png'), image);
  assert.deepEqual(output.read('ppt/media/image2_dsh2.png'), image);
  const slide = output.read('ppt/slides/slide2.xml')!.toString();
  assert.match(slide, /<p:cSld name="Annual Review">/);
  assert.match(slide, /<a:t>Annual Report &amp; Outlook<\/a:t>/);
  assert.match(slide, /<a:latin typeface="Explicit Sans"\/>/);
  assert.match(slide, /<a:srgbClr val="ff0000"\/>/);
  const slideRels = output.read('ppt/slides/_rels/slide2.xml.rels')!.toString();
  assert.match(slideRels, /Target="\.\.\/slideLayouts\/slideLayout1.xml"/);
  assert.match(slideRels, /Target="\.\.\/media\/image2_dsh2.png"/);
  assert.match(slideRels, /Target="\.\.\/notesSlides\/notesSlide1_dsh2.xml"/);
  const notesRels = output.read('ppt/notesSlides/_rels/notesSlide1_dsh2.xml.rels')!.toString();
  assert.match(notesRels, /Target="\.\.\/slides\/slide2.xml"/);
  const presentation = output.read('ppt/presentation.xml')!.toString();
  assert.match(presentation, /<p:sldId id="257" r:id="rIdDshSlide2_2"\/>/);
  assert.match(output.read('ppt/_rels/presentation.xml.rels')!.toString(), /Id="rIdDshSlide2_2"[^>]+Type="[^"]+\/slide"[^>]+Target="slides\/slide2.xml"/);
  assert.match(output.read('[Content_Types].xml')!.toString(), /PartName="\/ppt\/slides\/slide2.xml"/);
  assert.match(output.read('[Content_Types].xml')!.toString(), /PartName="\/ppt\/media\/image2_dsh2.png"/);
  assert.match(output.read('[Content_Types].xml')!.toString(), /PartName="\/ppt\/notesSlides\/notesSlide1_dsh2.xml"/);

  const reextracted = await extractPptxWorkedExampleTemplate(result.bytes);
  assert.equal(reextracted.slides.length, 2);
  assert.equal(reextracted.slides[1]!.part, 'ppt/slides/slide2.xml');
  assert.equal(reextracted.slides[1]!.layoutPart, 'ppt/slidelayouts/slidelayout1.xml');
  assert.equal(reextracted.slides[1]!.explicitFontCount, 1);
  assert.equal(reextracted.slides[1]!.explicitColorCount, 1);
  assert.deepEqual(await appendPptxWorkedExampleSlide(bytes, {
    source: 'quarterly-with-new-slide.pptx',
    templateSlide: 1,
    slideName: 'Annual Review',
    replacements: [{ from: 'Quarterly Report', to: 'Annual Report & Outlook' }],
  }), result);
});

test('PPTX 新增幻灯片无替换时保留源页字节并从根入口可达', async () => {
  const { bytes, parts } = fixture();
  const api = await import('../src/index.ts');
  assert.equal(api.appendPptxWorkedExampleSlide, appendPptxWorkedExampleSlide);
  const result = await api.appendPptxWorkedExampleSlide(bytes, { templateSlide: 1 });
  assert.deepEqual(result.replacements, []);
  assert.equal(result.slide.name, undefined);
  const output = openOfficePackage(result.bytes);
  assert.deepEqual(output.read('ppt/slides/slide1.xml'), parts.get('ppt/slides/slide1.xml'));
  assert.deepEqual(output.read('ppt/slides/slide2.xml'), parts.get('ppt/slides/slide1.xml'));
  assert.equal((await extractPptxWorkedExampleTemplate(result.bytes)).slides.length, 2);
});

test('PPTX 新增幻灯片递归克隆图表与嵌入工作簿并保留共享主题', async () => {
  const chart = '<c:chartSpace xmlns:c="urn:c" xmlns:r="urn:r"><c:chart><c:externalData r:id="rIdWorkbook"/></c:chart></c:chartSpace>';
  const workbook = Buffer.from([0x50, 0x4b, 3, 4, 0, 255]);
  const { bytes, parts } = fixture({
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/><Override PartName="/ppt/presentation.xml" ContentType="${CONTENT_TYPE}"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/></Types>`,
    'ppt/slides/_rels/slide1.xml.rels': relationships([
      ['rIdLayout', 'slideLayout', '../slideLayouts/slideLayout1.xml'],
      ['rIdChart', 'chart', '../charts/chart1.xml'],
    ]),
    'ppt/charts/chart1.xml': chart,
    'ppt/charts/_rels/chart1.xml.rels': relationships([['rIdWorkbook', 'package', '../embeddings/Microsoft_Excel_Worksheet1.xlsx']]),
    'ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx': { name: 'ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx', data: workbook },
  });
  const result = await appendPptxWorkedExampleSlide(bytes, { templateSlide: 1 });
  const output = openOfficePackage(result.bytes);
  assert.deepEqual(output.read('ppt/charts/chart1_dsh2.xml'), Buffer.from(chart));
  assert.deepEqual(output.read('ppt/embeddings/Microsoft_Excel_Worksheet1_dsh2.xlsx'), workbook);
  assert.match(output.read('ppt/slides/_rels/slide2.xml.rels')!.toString(), /Target="\.\.\/charts\/chart1_dsh2.xml"/);
  assert.match(output.read('ppt/charts/_rels/chart1_dsh2.xml.rels')!.toString(), /Target="\.\.\/embeddings\/Microsoft_Excel_Worksheet1_dsh2.xlsx"/);
  assert.deepEqual(output.read('ppt/theme/theme1.xml'), parts.get('ppt/theme/theme1.xml'));
  assert.equal((await extractPptxWorkedExampleTemplate(result.bytes)).slides.length, 2);
});

test('PPTX 新增幻灯片执行 127/128 页精确容量界', async () => {
  const build = (count: number): Buffer => {
    const overrides: Record<string, string> = {
      'ppt/presentation.xml': `<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst><p:sldIdLst>${Array.from({ length: count }, (_, index) => `<p:sldId id="${256 + index}" r:id="rIdSlide${index + 1}"/>`).join('')}</p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': relationships([
        ['rIdMaster', 'slideMaster', 'slideMasters/slideMaster1.xml'],
        ...Array.from({ length: count }, (_, index): [string, string, string] => [`rIdSlide${index + 1}`, 'slide', `slides/slide${index + 1}.xml`]),
      ]),
    };
    for (let index = 1; index <= count; index += 1) {
      overrides[`ppt/slides/slide${index}.xml`] = '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Quarterly Report</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
      overrides[`ppt/slides/_rels/slide${index}.xml.rels`] = relationships([['rIdLayout', 'slideLayout', '../slideLayouts/slideLayout1.xml']]);
    }
    return fixture(overrides).bytes;
  };
  const allowed = await appendPptxWorkedExampleSlide(build(127), { templateSlide: 127 });
  assert.equal(allowed.slide.index, 128);
  assert.equal((await extractPptxWorkedExampleTemplate(allowed.bytes, { maxSelectedParts: 512 })).slides.length, 128);
  await assert.rejects(appendPptxWorkedExampleSlide(build(128), { templateSlide: 128 }),
    error => error instanceof PptxWorkedExampleInstantiationError && error.kind === 'output-limit');
});

test('PPTX 新增幻灯片拒绝非法选项、歧义/缺失替换与输出越界', async () => {
  const { bytes } = fixture();
  await assert.rejects(appendPptxWorkedExampleSlide(bytes, {
    templateSlide: 1,
    replacements: [{ from: '', to: 'x' }],
  }), error => error instanceof PptxWorkedExampleInstantiationError && error.kind === 'invalid-options');
  for (const options of [
    null,
    {},
    { templateSlide: 0 },
    { templateSlide: 2 },
    { templateSlide: 1, slideName: '' },
    { templateSlide: 1, slideName: 'bad\u0000name' },
    { templateSlide: 1, replacements: [{ from: 'Quarterly Report', to: 'x' }, { from: 'Quarterly Report', to: 'y' }] },
    { templateSlide: 1, replacements: [{ from: 'Quarterly Report', to: 'x', slide: 1 }] },
    { templateSlide: 1, source: 's'.repeat(129) },
    { templateSlide: 1, slideName: 'n'.repeat(257) },
    { templateSlide: 1, replacements: [{ from: '', to: 'x' }] },
    { templateSlide: 1, replacements: [{ from: 'Quarterly Report', to: 'x'.repeat(16_385) }] },
    { templateSlide: 1, replacements: [{ from: 'x'.repeat(4097), to: 'y' }] },
    { templateSlide: 1, maxOutputBytes: 1 },
    { templateSlide: 1, unknown: true },
  ]) {
    await assert.rejects(appendPptxWorkedExampleSlide(bytes, options as never), PptxWorkedExampleInstantiationError);
  }
  const boundary = await appendPptxWorkedExampleSlide(bytes, {
    source: 's'.repeat(128),
    templateSlide: 1,
    slideName: 'n'.repeat(256),
    replacements: [{ from: 'Quarterly Report', to: 'x'.repeat(16_384) }],
  });
  assert.equal(boundary.slide.name!.length, 256);
  assert.equal((await extractPptxWorkedExampleTemplate(bytes, { maxSlides: 128 })).slides.length, 1);
  await assert.rejects(extractPptxWorkedExampleTemplate(bytes, { maxSlides: 129 }), PptxWorkedExampleTemplateError);
  await assert.rejects(appendPptxWorkedExampleSlide(bytes, {
    templateSlide: 1,
    replacements: [{ from: 'Missing', to: 'No' }],
  }), error => error instanceof PptxWorkedExampleInstantiationError && error.kind === 'match-not-found');
  const duplicate = '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Same</a:t></a:r></a:p><a:p><a:r><a:t>Same</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
  await assert.rejects(appendPptxWorkedExampleSlide(fixture({
    'ppt/presentation.xml': '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="2147483647" r:id="rIdSlide"/></p:sldIdLst></p:presentation>',
  }).bytes, { templateSlide: 1 }), error => error instanceof PptxWorkedExampleInstantiationError && error.kind === 'output-limit');
  await assert.rejects(appendPptxWorkedExampleSlide(fixture({ 'ppt/slides/slide1.xml': duplicate }).bytes, {
    templateSlide: 1,
    replacements: [{ from: 'Same', to: 'One' }],
  }), error => error instanceof PptxWorkedExampleInstantiationError && error.kind === 'ambiguous-match');
});
