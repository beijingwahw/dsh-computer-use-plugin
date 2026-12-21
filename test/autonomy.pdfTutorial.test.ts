import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePdfTutorial, parsePdfTutorialForm } from '../src/autonomy/pdfTutorial.ts';
import { createWebTutorialPort } from '../src/autonomy/webTutorial.ts';
import { runAutonomousLoop, type AutonomyDeps, type StepRecord } from '../src/autonomy/autoPilot.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';

const SOURCE = 'guide.pdf';

function escapePdf(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function pdfOf(
  lines: readonly string[],
  title = 'PDF tutorial',
  linesPerPage = Number.POSITIVE_INFINITY,
): Buffer {
  const pages = [lines.slice()];
  if (Number.isFinite(linesPerPage)) {
    pages.length = 0;
    for (let index = 0; index < lines.length; index += linesPerPage) {
      pages.push(lines.slice(index, index + linesPerPage));
    }
  }
  const units = [0];
  for (const char of pages.flat().join('')) {
    const code = char.charCodeAt(0);
    if (code <= 0xffff) units.push(code);
    else units.push(0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff));
  }
  const characters = [...new Set(units.filter(code => code !== 0))];
  const codes = new Map(characters.map(code => [code, code]));
  const encoded = (value: string) => [...value].flatMap(char => {
    const code = char.charCodeAt(0);
    return code <= 0xffff ? [codes.get(code)] : [codes.get(0xd800 + ((code - 0x10000) >> 10)), codes.get(0xdc00 + ((code - 0x10000) & 0x3ff))];
  }).map(code => code?.toString(16).padStart(4, '0')).join('');
  const cmap = [
    '/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> def',
    '/CMapName /Tutorial-Unicode def', '/CMapType 2 def',
    '1 begincodespacerange', '<0000> <FFFF>', 'endcodespacerange',
    `${characters.length} beginbfchar`,
    ...characters.map(code => `<${code.toString(16).padStart(4, '0')}> <${code.toString(16).padStart(4, '0')}>`),
    'endbfchar', 'endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end',
  ].join('\n');
  let pageWidth = 612;
  for (const line of lines) pageWidth = Math.max(pageWidth, line.length * 12 + 240);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type0 /BaseFont /TestUnicode /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 6 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /TestUnicode /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 5 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /TestUnicode /Flags 32 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 900 /StemV 80 >>',
    `<< /Length ${Buffer.byteLength(cmap)} >>\nstream\n${cmap}\nendstream`,
  ];
  const pageRefs: number[] = [];
  for (const pageLines of pages) {
    const pageHeight = Math.max(792, pageLines.length * 16 + 144);
    const stream = pageLines.map((line, index) => {
      const y = pageHeight - 72 - index * 16;
      const commands = `<${encoded(line)}> Tj`;
      return `BT /F1 12 Tf 72 ${y} Td\n${commands}\nET`;
    }).join('\n');
    const pageRef = objects.length + 1;
    pageRefs.push(pageRef);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageRef + 1} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    );
  }
  objects[1] = `<< /Type /Pages /Kids [${pageRefs.map(ref => `${ref} 0 R`).join(' ')}] /Count ${pageRefs.length} >>`;
  const infoRef = objects.length + 1;
  objects.push(`<< /Title (${escapePdf(title)}) >>`);
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < objects.length; index++) {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoRef} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

type PdfFormFieldSpec = {
  name: string;
  label?: string;
  type: 'text' | 'password' | 'choice' | 'checkbox' | 'radio' | 'button' | 'signature';
  required?: boolean;
  readOnly?: boolean;
  hidden?: boolean;
  page?: number;
  rect?: readonly [number, number, number, number];
  options?: ReadonlyArray<readonly [string, string]>;
  stringOptions?: boolean;
  exportValue?: string;
  value?: string;
};

function pdfFormOf(fields: readonly PdfFormFieldSpec[], pages = 1): Buffer {
  const objects: string[] = ['', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Length 0 >>\nstream\n\nendstream'];
  const pageRefs: number[] = [];
  const annotations = Array.from({ length: pages }, () => [] as number[]);
  for (let page = 0; page < pages; page++) {
    const content = 'BT /F1 12 Tf 72 720 Td (1. Complete the form.) Tj ET';
    objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
    const pageRef = objects.length + 1;
    pageRefs.push(pageRef);
    objects.push('');
  }
  const fieldRefs: number[] = [];
  for (const field of fields) {
    const page = field.page ?? 0;
    const ref = objects.length + 1;
    fieldRefs.push(ref);
    annotations[page].push(ref);
    const rect = field.rect ?? [100, 600, 300, 620];
    const flags = (field.readOnly ? 1 : 0) | (field.required ? 2 : 0) |
      (field.type === 'password' ? 8192 : 0) | (field.type === 'radio' ? 32768 : 0) |
      (field.type === 'button' ? 65536 : 0) | (field.type === 'choice' ? 131072 : 0);
    const type = field.type === 'choice' ? 'Ch' : field.type === 'signature' ? 'Sig' :
      field.type === 'text' || field.type === 'password' ? 'Tx' : 'Btn';
    const parts = [
      '/Type /Annot', '/Subtype /Widget', `/FT /${type}`, `/T (${escapePdf(field.name)})`,
      `/TU (${escapePdf(field.label ?? field.name)})`, `/Ff ${flags}`, `/F ${field.hidden ? 2 : 0}`,
      `/Rect [${rect.join(' ')}]`, `/P ${pageRefs[page]} 0 R`, '/DA (/F1 12 Tf 0 g)',
    ];
    if (field.type === 'choice') {
      const options = field.options ?? [['US', 'United States']];
      parts.push(field.stringOptions
        ? `/Opt [${options.map(([value]) => `(${escapePdf(value)})`).join(' ')}]`
        : `/Opt [${options.map(([value, label]) => `[(${escapePdf(value)}) (${escapePdf(label)})]`).join(' ')}]`);
      parts.push(`/V (${escapePdf(field.value ?? 'US')})`);
    } else if (field.type === 'checkbox' || field.type === 'radio') {
      const exportValue = field.exportValue ?? 'Yes';
      parts.push(`/V /${exportValue}`, `/AS /${exportValue}`, `/AP << /N << /${exportValue} 4 0 R /Off 4 0 R >> >>`);
    } else if (field.type === 'button') {
      parts.push('/A << /S /JavaScript /JS (app.alert\\(x\\)) >>');
    } else if (field.type !== 'signature') {
      parts.push(`/V (${escapePdf(field.value ?? '')})`);
    }
    objects.push(`<< ${parts.join(' ')} >>`);
  }
  const infoRef = objects.length + 1;
  objects.push('<< /Title (Form tutorial) >>');
  objects[0] = `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fieldRefs.map(ref => `${ref} 0 R`).join(' ')}] /DA (/F1 0 Tf 0 g) /DR << /Font << /F1 3 0 R >> >> /NeedAppearances true >>`;
  objects[1] = `<< /Type /Pages /Kids [${pageRefs.map(ref => `${ref} 0 R`).join(' ')}] /Count ${pageRefs.length} >>`;
  for (let page = 0; page < pages; page++) {
    objects[pageRefs[page] - 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageRefs[page] - 1} 0 R /Annots [${annotations[page].map(ref => `${ref} 0 R`).join(' ')}] >>`;
  }
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < objects.length; index++) {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoRef} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

const ENCRYPTED_PDF = Buffer.from(
  'JVBERi0xLjMKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPDI0ZjdiNzEyZGY+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9SZXNvdXJjZXMgPDwKPj4KL01lZGlhQm94IFsgMC4wIDAuMCA2MTIgNzkyIF0KL1BhcmVudCAyIDAgUgo+PgplbmRvYmoKNSAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8MGU1MjI5MjVhM2U0ZTg3NGMzY2ZhY2JlZjUxMWE3M2FjNGVjMmJkODY1ZGNkM2Q0NjI3NjE0OTE3YWJmZDdlND4KL1UgPDAxODBmY2VkMTZhNjA0MjJmNDJjNDhhNTMzZjMzYjRlMjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA1OSAwMDAwMCBuIAowMDAwMDAwMTE4IDAwMDAwIG4gCjAwMDAwMDAxNjcgMDAwMDAgbiAKMDAwMDAwMDI2MSAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDYKL1Jvb3QgMyAwIFIKL0luZm8gMSAwIFIKL0lEIFsgPDM1NjEzMTMyNjIzNzY0MzczODM1NjEzNjY0MzUzNTM3MzUzNjM5NjI2MjM3MzA2NDMyMzQzMjMyNjEzNzMwMzk+IDwzNTYxMzEzMjYyMzc2NDM3MzgzNTYxMzY2NDM1MzUzNzM1MzYzOTYyNjIzNzMwNjQzMjM0MzIzMjYxMzczMDM5PiBdCi9FbmNyeXB0IDUgMCBSCj4+CnN0YXJ0eHJlZgo0NzYKJSVFT0YK',
  'base64',
);

function encryptedPdfWithHiddenTrailerReference(): Buffer {
  const text = ENCRYPTED_PDF.toString('latin1');
  const padding = Array.from({ length: 138 }, (_, index) => `/Pad${index} null`).join(' ');
  return Buffer.from(text.replace(/\/Encrypt 5 0 R\s*>>/, `/Encrypt 5 0 R ${padding} >>`), 'latin1');
}

function click(label: string): StepRecord['action'] {
  return {
    kind: 'click',
    target: { bbox: { x0: 1, y0: 2, x1: 30, y1: 40 }, center: { x: 10, y: 20 }, label },
    rationale: `点击 ${label}`,
    expectedEffect: '界面更新',
    utility: 0.8,
    riskTier: 'benign',
  };
}

test('PDF 教程按连续编号、续行与元数据生产步骤', async () => {
  const document = await parsePdfTutorial(pdfOf([
    '1. Open the "Accounts" page.',
    '',
    '   Use the account created for this task.',
    '2) Click "Save".',
  ], 'Accounts guide'), { source: SOURCE, timeoutMs: 15_000 });
  assert.equal(document.source, SOURCE);
  assert.equal(document.title, 'Accounts guide');
  assert.deepEqual(document.steps.map(step => step.stepId), ['step-1', 'step-2']);
  assert.equal(document.steps[0].instruction, 'Open the "Accounts" page. Use the account created for this task.');
  assert.deepEqual(document.steps[0].targets, ['Accounts']);
  assert.deepEqual(document.steps[1].targets, ['Save']);
});

test('PDF 教程占位符生产精确字段、必填标记与去重目标', async () => {
  const document = await parsePdfTutorial(pdfOf([
    'Step 1: Enter {{email}}* in the "Email" field.',
    'Then type {{email}} again and click "Save".',
  ]), { source: SOURCE });
  assert.deepEqual(document.steps[0].fields, [{ name: 'email', label: 'Email', required: true }]);
  assert.deepEqual(document.steps[0].targets, ['Email', 'Save']);
  const port = createWebTutorialPort({ document, inputs: { email: 'ada@example.test' } });
  const action: StepRecord['action'] = {
    kind: 'type',
    target: { bbox: { x0: 1, y0: 2, x1: 30, y1: 40 }, center: { x: 10, y: 20 }, label: 'Email' },
    payload: { text: 'ada@example.test' }, rationale: '填写邮箱', expectedEffect: '已填写', utility: 0.8, riskTier: 'benign',
  };
  const allowed = await port.authorize({ goal: 'PDF 教程', successCriteria: ['已保存'], specRevision: null, action, requestedAt: 1 });
  assert.equal(allowed.status, 'allow');
  assert.match(allowed.instruction, /ada@example\.test/);
});

test('PDF 教程支持中文编号与引号目标', async () => {
  const document = await parsePdfTutorial(pdfOf(['1、点击“账户”。', '2. 点击「保存」。']), { source: SOURCE });
  assert.deepEqual(document.steps.map(step => step.targets), [['账户'], ['保存']]);
});

test('PDF 教程拒绝空来源、非字节、非 PDF、截断与扫描件', async () => {
  await assert.rejects(parsePdfTutorial(pdfOf(['1. Open "Accounts".']), { source: ' guide.pdf' }), /source/);
  await assert.rejects(parsePdfTutorial('1. Open.' as unknown as Uint8Array, { source: SOURCE }), /bytes/);
  await assert.rejects(parsePdfTutorial(new Uint8Array(Buffer.from('not a pdf')), { source: SOURCE }), /PDF/);
  const truncated = pdfOf(['1. Open "Accounts".']);
  await assert.rejects(parsePdfTutorial(truncated.subarray(0, truncated.length - 20), { source: SOURCE }), /PDF/);
  await assert.rejects(parsePdfTutorial(pdfOf([]), { source: SOURCE }), /text|steps/i);
});

test('PDF 教程拒绝缺号、重号、无步骤、超长指令与畸形占位符', async () => {
  const invalid: (readonly string[])[] = [
    ['1. First.', '3. Third.'],
    ['1. First.', '1. Duplicate.'],
    ['Open the application.'],
    ['1. ' + 'x'.repeat(501)],
    ['1. Enter {{bad-name}}.'],
    ['1. ' + Array.from({ length: 33 }, (_, index) => `{{field${index}}}`).join(' ')],
    ['1. ' + 'x'.repeat(2001)],
    Array.from({ length: 129 }, (_, index) => `${index + 1}. Step text.`),
  ];
  for (const lines of invalid) {
    await assert.rejects(parsePdfTutorial(pdfOf(lines), { source: SOURCE }), /step|instruction|placeholder|field|line/i, lines.join('\n'));
  }
  const exactFields = await parsePdfTutorial(pdfOf([
    '1. ' + Array.from({ length: 32 }, (_, index) => `{{field${index}}}`).join(' '),
  ]), { source: SOURCE });
  assert.equal(exactFields.steps[0].fields.length, 32);
  const exactInstruction = await parsePdfTutorial(pdfOf(['1. ' + 'x'.repeat(500)]), { source: SOURCE });
  assert.equal(exactInstruction.steps[0].instruction.length, 500);
  await assert.rejects(
    parsePdfTutorial(pdfOf(['x'.repeat(2000)]), { source: SOURCE }),
    /must start with step 1/,
  );
  await assert.rejects(
    parsePdfTutorial(pdfOf(['x'.repeat(2001)]), { source: SOURCE }),
    /line/,
  );
  const exactSteps = await parsePdfTutorial(pdfOf(
    Array.from({ length: 128 }, (_, index) => `${index + 1}. Step text.`),
  ), { source: SOURCE });
  assert.equal(exactSteps.steps.length, 128);
  const expectedSteps = Array.from(
    { length: 128 },
    (_, index) => `step-${index + 1}`,
  );
  assert.deepEqual(exactSteps.steps.map(step => step.stepId), expectedSteps);
  const unbound = await parsePdfTutorial(pdfOf(['1. Enter {{name}}.']), { source: SOURCE });
  assert.throws(() => createWebTutorialPort({ document: unbound }), /missing input/);
});

test('PDF 教程拒绝超过 16 个唯一引号目标', async () => {
  const exactTargets = Array.from({ length: 16 }, (_, index) => `"Target ${index}"`).join(' ');
  const accepted = await parsePdfTutorial(pdfOf([`1. Click ${exactTargets}.`]), { source: SOURCE });
  assert.equal(accepted.steps[0].targets.length, 16);
  const targets = Array.from({ length: 17 }, (_, index) => `"Target ${index}"`).join(' ');
  await assert.rejects(parsePdfTutorial(pdfOf([`1. Click ${targets}.`]), { source: SOURCE }), /target/i);
});

test('PDF 教程字节、页数、文本与超时参数有界且输入快照不受调用后篡改', async () => {
  const bytes = pdfOf(['1. Open "Accounts".']);
  const accepted = await parsePdfTutorial(bytes, {
    source: SOURCE,
    maxBytes: bytes.length,
    maxPages: 1,
    timeoutMs: 60_000,
  });
  assert.equal(accepted.steps.length, 1);
  const longSource = await parsePdfTutorial(bytes, { source: 's'.repeat(128) });
  assert.equal(longSource.source.length, 128);
  await assert.rejects(parsePdfTutorial(bytes, { source: 's'.repeat(129) }), /source/);
  await assert.rejects(parsePdfTutorial(bytes, { source: SOURCE, maxBytes: bytes.length - 1 }), /byte/i);
  for (const options of [
    { maxBytes: 0 }, { maxBytes: 16 * 1024 * 1024 + 1 },
    { maxPages: 0 }, { maxPages: 129 }, { timeoutMs: 0 }, { timeoutMs: 60_001 }, { timeoutMs: 1.5 },
  ]) {
    await assert.rejects(parsePdfTutorial(bytes, { source: SOURCE, ...options }), /byte|page|timeout/i);
  }
  const mutable = new Uint8Array(bytes);
  const pending = parsePdfTutorial(mutable, { source: SOURCE });
  mutable.fill(0);
  assert.equal((await pending).steps.length, 1);
});

test('PDF 教程锁定 128 页精确界并拒绝 129 页', async () => {
  const lines = Array.from({ length: 129 }, (_, index) => `${index + 1}. Step text.`);
  const accepted = await parsePdfTutorial(
    pdfOf(lines.slice(0, 128), 'PDF tutorial', 1),
    { source: SOURCE, maxPages: 128 },
  );
  assert.equal(accepted.steps.length, 128);
  await assert.rejects(
    parsePdfTutorial(pdfOf(lines, 'PDF tutorial', 1), { source: SOURCE }),
    /page/,
  );
  await assert.rejects(
    parsePdfTutorial(pdfOf(['1. First.', '2. Second.'], 'PDF tutorial', 1), { source: SOURCE, maxPages: 1 }),
    /page/,
  );
});

test('PDF 教程默认超时实际为 5000ms 且繁忙解析可被截止', async (context) => {
  const realSetTimeout = globalThis.setTimeout;
  const delays: unknown[] = [];
  context.mock.method(globalThis, 'setTimeout', ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    delays.push(delay);
    return realSetTimeout(callback, delay, ...args);
  }) as typeof setTimeout);
  await parsePdfTutorial(pdfOf(['1. Open "Accounts".']), { source: SOURCE });
  assert.deepEqual(delays, [5000]);
  const busyLines = Array.from({ length: 128 }, (_, index) => `${index + 1}. Step text.`);
  const busy = pdfOf(busyLines, 'PDF tutorial', 1);
  await assert.rejects(parsePdfTutorial(busy, { source: SOURCE, timeoutMs: 1 }), /timed out/);
});

test('PDF 教程拒绝尾部加密引用而不尝试口令', async () => {
  await assert.rejects(parsePdfTutorial(ENCRYPTED_PDF, { source: SOURCE }), /encrypted|password/i);
});

test('PDF 教程加密引用离开尾部窗口时由 PDF.js 口令回调拒绝', async () => {
  const encrypted = encryptedPdfWithHiddenTrailerReference();
  assert.doesNotMatch(encrypted.subarray(-1024).toString('latin1'), /\/Encrypt/);
  await assert.rejects(parsePdfTutorial(encrypted, { source: SOURCE }), /encrypted|password/i);
});

test('PDF 教程聚合文本锁定 1048576 字符精确界', async () => {
  const exactLines = [
    ...Array.from({ length: 524 }, () => 'x'.repeat(2000)),
    'x'.repeat(576),
  ];
  await assert.rejects(
    parsePdfTutorial(pdfOf(exactLines, 'PDF tutorial', 5), { source: SOURCE }),
    /must start with step 1/,
  );
  await assert.rejects(
    parsePdfTutorial(pdfOf([...exactLines.slice(0, -1), 'x'.repeat(577)], 'PDF tutorial', 5), { source: SOURCE }),
    /character limit/i,
  );
});

test('PDF 教程文本项锁定 200000 精确界并拒绝 200001', async () => {
  const exactItems = pdfOf(
    Array.from({ length: 200_000 }, () => 'x'),
    'PDF tutorial',
    1600,
  );
  await assert.rejects(
    parsePdfTutorial(exactItems, { source: SOURCE, timeoutMs: 60_000 }),
    /must start with step 1/,
  );
  const excessItems = pdfOf(
    Array.from({ length: 200_001 }, () => 'x'),
    'PDF tutorial',
    1600,
  );
  await assert.rejects(
    parsePdfTutorial(excessItems, { source: SOURCE, timeoutMs: 60_000 }),
    /text item limit/i,
  );
});

test('PDF AcroForm 生产有界字段证据且不泄漏当前值', async () => {
  const bytes = pdfFormOf([
    { name: 'email', label: 'Email address', type: 'text', required: true, value: 'secret-current-value' },
    { name: 'password', label: 'Password', type: 'password', readOnly: true },
    { name: 'country', label: 'Country', type: 'choice', options: [['US', 'United States'], ['CA', 'Canada']] },
    { name: 'agree', label: 'Agree', type: 'checkbox' },
    { name: 'plan', label: 'Plan', type: 'radio', exportValue: 'basic' },
    { name: 'plan', label: 'Plan', type: 'radio', exportValue: 'pro' },
    { name: 'submit', label: 'Submit', type: 'button' },
    { name: 'signature', label: 'Signature', type: 'signature', hidden: true },
  ]);
  const form = await parsePdfTutorialForm(bytes, { source: SOURCE });
  assert.equal(form.schemaVersion, 1);
  assert.equal(form.source, SOURCE);
  assert.equal(form.truncated, false);
  assert.deepEqual(form.fields.map(field => field.name), [
    'email', 'password', 'country', 'agree', 'plan', 'submit', 'signature',
  ]);
  const email = form.fields[0];
  assert.equal(email.label, 'Email address');
  assert.equal(email.type, 'text');
  assert.equal(email.required, true);
  assert.equal(email.readOnly, false);
  assert.deepEqual(email.widgets, [{ page: 1, rect: [100, 600, 300, 620], hidden: false }]);
  assert.equal(form.fields[1].type, 'password');
  assert.equal(form.fields[1].readOnly, true);
  assert.deepEqual(form.fields[2].options, [
    { value: 'US', label: 'United States' },
    { value: 'CA', label: 'Canada' },
  ]);
  assert.equal(form.fields[3].type, 'checkbox');
  assert.deepEqual(form.fields[4].exportValues, ['basic', 'pro']);
  assert.equal(form.fields[4].widgets.length, 2);
  assert.equal(form.fields[5].type, 'button');
  assert.equal(form.fields[6].type, 'signature');
  assert.equal(form.fields[6].widgets[0].hidden, true);
  assert.doesNotMatch(JSON.stringify(form), /secret-current-value/);
});

test('PDF AcroForm 跨页分组同名字段并保留逐 widget 页面证据', async () => {
  const form = await parsePdfTutorialForm(pdfFormOf([
    { name: 'plan', label: 'Plan', type: 'radio', exportValue: 'basic', page: 0, rect: [10, 10, 20, 20] },
    { name: 'plan', label: 'Plan', type: 'radio', exportValue: 'pro', page: 1, rect: [30, 30, 40, 40] },
  ], 2), { source: SOURCE });
  assert.equal(form.fields.length, 1);
  assert.deepEqual(form.fields[0].widgets, [
    { page: 1, rect: [10, 10, 20, 20], hidden: false },
    { page: 2, rect: [30, 30, 40, 40], hidden: false },
  ]);
  assert.deepEqual(form.fields[0].exportValues, ['basic', 'pro']);
});

test('PDF AcroForm 合并一致 choice 选项并拒绝跨 widget 冲突', async () => {
  const accepted = await parsePdfTutorialForm(pdfFormOf([
    { name: 'country', type: 'choice', page: 0, options: [['US', 'United States'], ['CA', 'Canada']] },
    { name: 'country', type: 'choice', page: 1, options: [['US', 'United States'], ['CA', 'Canada']] },
  ], 2), { source: SOURCE });
  assert.equal(accepted.fields[0].options?.length, 2);
  await assert.rejects(parsePdfTutorialForm(pdfFormOf([
    { name: 'country', type: 'choice', page: 0, options: [['US', 'United States']] },
    { name: 'country', type: 'choice', page: 1, options: [['CA', 'Canada']] },
  ], 2), { source: SOURCE }), /conflicting options/i);
});

test('PDF AcroForm 接受字符串形式 choice 选项并保留值标签同形契约', async () => {
  const form = await parsePdfTutorialForm(pdfFormOf([
    { name: 'size', type: 'choice', stringOptions: true, options: [['S', 'Small'], ['L', 'Large']] },
  ]), { source: SOURCE });
  assert.deepEqual(form.fields[0].options, [
    { value: 'S', label: 'S' },
    { value: 'L', label: 'L' },
  ]);
});

test('PDF AcroForm 拒绝无字段 PDF 并严格校验容量参数', async () => {
  await assert.rejects(parsePdfTutorialForm(pdfOf(['1. Open "Accounts".']), { source: SOURCE }), /form|field/i);
  const bytes = pdfFormOf([
    { name: 'first', type: 'text' },
    { name: 'second', type: 'text' },
  ]);
  const exact = await parsePdfTutorialForm(bytes, { source: SOURCE, maxFields: 2, maxWidgets: 2 });
  assert.equal(exact.fields.length, 2);
  await assert.rejects(parsePdfTutorialForm(bytes, { source: SOURCE, maxFields: 1 }), /field.*limit/i);
  await assert.rejects(parsePdfTutorialForm(bytes, { source: SOURCE, maxWidgets: 1 }), /widget.*limit/i);
  for (const options of [{ maxFields: 0 }, { maxFields: 513 }, { maxWidgets: 0 }, { maxWidgets: 4097 }]) {
    await assert.rejects(parsePdfTutorialForm(bytes, { source: SOURCE, ...options }), /field|widget/i);
  }
});

test('PDF AcroForm 复用 PDF 输入边界并公开根入口 API', async () => {
  const bytes = pdfFormOf([{ name: 'email', type: 'text' }]);
  await assert.rejects(parsePdfTutorialForm(bytes, { source: ' form.pdf' }), /source/);
  await assert.rejects(parsePdfTutorialForm(new Uint8Array(Buffer.from('not a pdf')), { source: SOURCE }), /PDF/);
  await assert.rejects(parsePdfTutorialForm(ENCRYPTED_PDF, { source: SOURCE }), /encrypted|password/i);
  const publicApi = await import('../src/index.ts');
  assert.equal(typeof publicApi.parsePdfTutorialForm, 'function');
});

test('根入口公开 PDF 教程解析 API', async () => {
  const publicApi = await import('../src/index.ts');
  assert.equal(typeof publicApi.parsePdfTutorial, 'function');
});

test('真实自主环消费 PDF 教程端口并在两步完成后封锁', async () => {
  const document = await parsePdfTutorial(pdfOf(['1. Click "Next".', '2. Click "Finish".']), { source: SOURCE });
  const port = createWebTutorialPort({ document });
  const actions = [click('Next'), click('Finish'), click('Finish')];
  const events: string[] = [];
  let index = 0;
  const deps = {
    perceive: async () => ({ takenAt: 1_000, width: 100, height: 100, dhash: 'abc', elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: 'test', degraded: [] }),
    policy: { decide: async () => ({ action: actions[index++], uncertain: false, degraded: false }) },
    execute: async () => { events.push('execute'); return { outcome: 'progress' as const }; },
    goal: new GoalStateMachine({ goal: 'PDF 教程', successCriteria: ['已完成'], maxSteps: 3, timeBudgetSec: 30 }),
    tutorialSteps: port,
    sleep: async () => {},
    now: () => 1_000,
  } as AutonomyDeps;
  const result = await runAutonomousLoop(deps, { maxSteps: 3 });
  assert.equal(port.cursor, 2);
  assert.deepEqual(events, ['execute', 'execute']);
  assert.notEqual(result.phase, 'completed');
});
