import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { openOfficePackage, type OfficePackageEntry } from './officePackage.js';

const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_XML_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const ODP_MIMETYPE = 'application/vnd.oasis.opendocument.presentation';
const NS_OFFICE = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
const NS_STYLE = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
const NS_TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
const NS_DRAW = 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0';
const NS_MANIFEST = 'urn:oasis:names:tc:opendocument:xmlns:manifest:1.0';
const NS_XSLFO = 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0';
const NS_XMLNS = 'http://www.w3.org/2000/xmlns/';
const NS_XML = 'http://www.w3.org/XML/1998/namespace';
const REQUIRED_PARTS = ['content.xml', 'styles.xml', 'meta-inf/manifest.xml'] as const;

export interface OdpWorkedExampleTemplateOptions {
  source?: string;
  maxBytes?: number;
  maxXmlTokens?: number;
  maxSlides?: number;
  maxMasters?: number;
  maxStyles?: number;
  maxFonts?: number;
  maxColors?: number;
}

export interface OdpTemplateStyle {
  name: string;
  family?: string;
  parentStyleName?: string;
  fontFamily?: string;
  fontSize?: string;
  color?: string;
  backgroundColor?: string;
}

export interface OdpTemplateMasterPage {
  name: string;
  layoutName?: string;
}

export interface OdpTemplatePageLayout {
  name: string;
  width?: string;
  height?: string;
  backgroundColor?: string;
}

export interface OdpTemplateSlide {
  index: number;
  name: string;
  masterPageName?: string;
  styleName?: string;
  paragraphs: string[];
}

export interface OdpTemplatePartEvidence {
  part: string;
  bytes: number;
  sha256: string;
}

export interface OdpWorkedExampleTemplate {
  schemaVersion: 1;
  source: string;
  automaticApplication: false;
  package: {
    sha256: string;
    bytes: number;
    entryCount: number;
    slideCount: number;
    masterCount: number;
    layoutCount: number;
    styleCount: number;
  };
  masterPages: OdpTemplateMasterPage[];
  layouts: OdpTemplatePageLayout[];
  styles: OdpTemplateStyle[];
  slides: OdpTemplateSlide[];
  fonts: string[];
  colors: string[];
  parts: OdpTemplatePartEvidence[];
}

export interface OdpWorkedExampleReplacement {
  from: string;
  to: string;
  all?: boolean;
  slide?: number;
}

export interface OdpWorkedExampleInstantiationOptions {
  source?: string;
  replacements: OdpWorkedExampleReplacement[];
  maxOutputBytes?: number;
}

export interface OdpWorkedExampleChangedPart {
  part: string;
  beforeBytes: number;
  afterBytes: number;
  beforeSha256: string;
  afterSha256: string;
}

export interface OdpWorkedExampleInstantiation {
  schemaVersion: 1;
  source: string;
  bytes: Buffer;
  package: {
    sourceSha256: string;
    sourceBytes: number;
    sha256: string;
    bytes: number;
    entryCount: number;
  };
  replacements: Array<{ from: string; occurrences: number; slides: string[] }>;
  changedParts: OdpWorkedExampleChangedPart[];
  unchangedPartCount: number;
}

export interface OdpWorkedExampleSlideReplacement {
  from: string;
  to: string;
  all?: boolean;
}

export interface OdpWorkedExampleSlideOptions {
  source?: string;
  templateSlide: number;
  slideName?: string;
  replacements?: readonly OdpWorkedExampleSlideReplacement[];
  maxOutputBytes?: number;
}

export interface OdpWorkedExampleSlideInstantiation {
  schemaVersion: 1;
  source: string;
  bytes: Buffer;
  package: {
    sourceSha256: string;
    sourceBytes: number;
    sha256: string;
    bytes: number;
    entryCount: number;
  };
  slide: {
    index: number;
    name: string;
    templateSlide: number;
    masterPageName?: string;
    styleName?: string;
  };
  replacements: Array<{ from: string; occurrences: number; slides: string[] }>;
  changedParts: OdpWorkedExampleChangedPart[];
  unchangedPartCount: number;
}

export class OdpWorkedExampleTemplateError extends Error {
  readonly kind: string;

  constructor(kind: string, message: string) {
    super(message);
    this.name = 'OdpWorkedExampleTemplateError';
    this.kind = kind;
  }
}

export class OdpWorkedExampleInstantiationError extends Error {
  readonly kind: string;

  constructor(kind: string, message: string) {
    super(message);
    this.name = 'OdpWorkedExampleInstantiationError';
    this.kind = kind;
  }
}

interface XmlAttribute {
  name: string;
  value: string;
  namespace?: string;
}

interface XmlToken {
  kind: 'tag' | 'text';
  start: number;
  end: number;
  qualified?: string;
  local?: string;
  namespace?: string;
  attrs?: XmlAttribute[];
  closing: boolean;
  selfClosing: boolean;
  depth: number;
  text?: string;
}

interface ElementRange {
  open: number;
  close: number;
}

interface DecodedUnit {
  start: number;
  end: number;
}

interface DecodedText {
  text: string;
  units: DecodedUnit[];
}

interface TextSegment {
  kind: 'literal' | 'space' | 'tab' | 'break';
  rawStart: number;
  rawEnd: number;
  decodedStart: number;
  decodedEnd: number;
  value: string;
  units: DecodedUnit[];
}

interface Paragraph {
  start: number;
  end: number;
  slideIndex: number;
  segments: TextSegment[];
  text: string;
}

interface ContentAnalysis {
  slides: Array<{ index: number; name: string; masterPageName?: string; styleName?: string; start: number; end: number; paragraphs: Paragraph[] }>;
  paragraphs: Paragraph[];
}

interface RawEdit {
  start: number;
  end: number;
  text: string;
}

function templateFail(kind: string, message: string): never {
  throw new OdpWorkedExampleTemplateError(kind, message);
}

function instantiationFail(kind: string, message: string): never {
  throw new OdpWorkedExampleInstantiationError(kind, message);
}

function integerOption(value: unknown, fallback: number, maximum: number, name: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > maximum) {
    templateFail('invalid-options', `${name} must be an integer between 1 and ${maximum}`);
  }
  return value;
}

function validateTemplateOptions(options: OdpWorkedExampleTemplateOptions): Required<OdpWorkedExampleTemplateOptions> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) templateFail('invalid-options', 'options must be an object');
  const allowed = new Set(['source', 'maxBytes', 'maxXmlTokens', 'maxSlides', 'maxMasters', 'maxStyles', 'maxFonts', 'maxColors']);
  for (const key of Object.keys(options)) if (!allowed.has(key)) templateFail('invalid-options', `unknown option: ${key}`);
  const source = options.source ?? 'odp-worked-example';
  if (typeof source !== 'string' || source.trim() === '' || source.trim() !== source || source.length > 128 || /[\u0000-\u001f\u007f]/.test(source)) {
    templateFail('invalid-options', 'source must be a trimmed bounded string without control characters');
  }
  return {
    source,
    maxBytes: integerOption(options.maxBytes, MAX_ARCHIVE_BYTES, MAX_ARCHIVE_BYTES, 'maxBytes'),
    maxXmlTokens: integerOption(options.maxXmlTokens, 1_000_000, 2_000_000, 'maxXmlTokens'),
    maxSlides: integerOption(options.maxSlides, 128, 128, 'maxSlides'),
    maxMasters: integerOption(options.maxMasters, 128, 128, 'maxMasters'),
    maxStyles: integerOption(options.maxStyles, 2048, 4096, 'maxStyles'),
    maxFonts: integerOption(options.maxFonts, 512, 1024, 'maxFonts'),
    maxColors: integerOption(options.maxColors, 512, 1024, 'maxColors'),
  };
}

function validXmlText(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index++;
      continue;
    }
    if (unit >= 0xdc00 && unit <= 0xdfff) return false;
    if (unit === 9 || unit === 10 || unit === 13) continue;
    if (unit < 0x20 || unit > 0x10ffff || unit === 0xfffe || unit === 0xffff) return false;
  }
  return true;
}

function decodeEntities(raw: string, base = 0): DecodedText {
  if (/&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);)/.test(raw)) templateFail('invalid-xml', 'unsupported XML entity');
  let text = '';
  const units: DecodedUnit[] = [];
  const pattern = /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);|[\s\S]/g;
  for (let match = pattern.exec(raw); match; match = pattern.exec(raw)) {
    let decoded: string;
    let start = base + match.index;
    let end = base + match.index + match[0].length;
    if (match[1] === undefined) {
      decoded = match[0];
    } else {
      const entity = match[1];
      if (entity === 'amp') decoded = '&';
      else if (entity === 'lt') decoded = '<';
      else if (entity === 'gt') decoded = '>';
      else if (entity === 'quot') decoded = '"';
      else if (entity === 'apos') decoded = "'";
      else {
        const hex = entity.startsWith('#x');
        const point = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
        if (!Number.isFinite(point) || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) || point === 0xfffe || point === 0xffff) {
          templateFail('invalid-xml', 'invalid XML character reference');
        }
        decoded = String.fromCodePoint(point);
      }
    }
    for (let index = 0; index < decoded.length; index++) {
      text += decoded[index];
      units.push({ start, end });
    }
  }
  return { text, units };
}

function validateQualifiedName(name: string): void {
  const parts = name.split(':');
  if (parts.length > 2 || parts.some(part => !/^[A-Za-z_][\w.-]*$/.test(part))) {
    templateFail('invalid-xml', `invalid XML qualified name: ${name}`);
  }
}

function parseAttributes(source: string): XmlAttribute[] {
  const attrs: XmlAttribute[] = [];
  const names = new Set<string>();
  const pattern = /([A-Za-z_][\w:.-]*)\s*=\s*(["'])([\s\S]*?)\2/g;
  let cursor = 0;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    if (source.slice(cursor, match.index).trim() !== '') templateFail('invalid-xml', 'malformed XML attributes');
    const name = match[1].toLowerCase();
    validateQualifiedName(name);
    if (names.has(name)) templateFail('invalid-xml', `duplicate XML attribute: ${name}`);
    names.add(name);
    const decoded = decodeEntities(match[3]);
    if (!validXmlText(decoded.text)) templateFail('invalid-xml', 'XML attribute contains an invalid character');
    attrs.push({ name, value: decoded.text });
    cursor = pattern.lastIndex;
  }
  if (source.slice(cursor).trim() !== '') templateFail('invalid-xml', 'malformed XML attributes');
  return attrs;
}

function parseXml(xml: string, part: string, budget: { tokens: number }, maxTokens: number): XmlToken[] {
  if (xml.length > MAX_XML_BYTES || /<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(xml)) templateFail('invalid-xml', `unsupported or oversized XML part: ${part}`);
  const tokens: XmlToken[] = [];
  const stack: Array<{ qualified: string; depth: number; namespaces: Map<string, string> }> = [];
  const pattern = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<[^>]*>|[^<]+/g;
  let rootSeen = false;
  for (let match = pattern.exec(xml); match; match = pattern.exec(xml)) {
    if (++budget.tokens > maxTokens) templateFail('xml-token-limit', 'ODP XML token limit exceeded');
    const raw = match[0];
    const start = match.index;
    const end = pattern.lastIndex;
    if (raw.startsWith('<!--') || raw.startsWith('<?')) continue;
    if (!raw.startsWith('<')) {
      if (stack.length === 0 && raw.trim() !== '') templateFail('invalid-xml', `text outside root element in ${part}`);
      const decoded = decodeEntities(raw, start);
      if (!validXmlText(decoded.text)) templateFail('invalid-xml', `invalid XML text in ${part}`);
      tokens.push({ kind: 'text', start, end, closing: false, selfClosing: false, depth: stack.length, text: raw });
      continue;
    }
    const parsed = /^<\s*(\/?)\s*([A-Za-z_][\w:.-]*)([\s\S]*?)(\/?)\s*>$/.exec(raw);
    if (!parsed) templateFail('invalid-xml', `malformed XML tag in ${part}`);
    const closing = parsed[1] === '/';
    const selfClosing = !closing && parsed[4] === '/';
    const qualified = parsed[2].toLowerCase();
    validateQualifiedName(qualified);
    const local = qualified.split(':').pop()!;
    if (closing) {
      const open = stack.pop();
      if (!open || open.qualified !== qualified) templateFail('invalid-xml', `mismatched XML close tag in ${part}`);
      tokens.push({ kind: 'tag', start, end, qualified, local, attrs: [], closing: true, selfClosing: false, depth: open.depth });
    } else {
      if (stack.length === 0) {
        if (rootSeen) templateFail('invalid-xml', `multiple root elements in ${part}`);
        rootSeen = true;
      }
      const depth = stack.length + 1;
      const attrs = parseAttributes(parsed[3]);
      const namespaces = new Map<string, string>(stack.at(-1)?.namespaces ?? [['xml', NS_XML]]);
      for (const attr of attrs) {
        if (attr.name === 'xmlns') {
          if (attr.value === '') namespaces.delete('');
          else namespaces.set('', attr.value);
        } else if (attr.name.startsWith('xmlns:')) {
          const prefix = attr.name.slice(6);
          if (prefix === 'xmlns' || attr.value === '' || (prefix === 'xml') !== (attr.value === NS_XML)) {
            templateFail('invalid-xml', `invalid XML namespace declaration: ${attr.name}`);
          }
          namespaces.set(prefix, attr.value);
        }
      }
      for (const attr of attrs) {
        if (attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) attr.namespace = NS_XMLNS;
        else {
          const attrColon = attr.name.indexOf(':');
          if (attrColon < 0) attr.namespace = undefined;
          else {
            const namespace = namespaces.get(attr.name.slice(0, attrColon));
            if (namespace === undefined || namespace === '') templateFail('invalid-xml', `unbound XML attribute prefix: ${attr.name}`);
            attr.namespace = namespace;
          }
        }
      }
      const expandedAttributes = new Set<string>();
      for (const attr of attrs) {
        const expanded = `${attr.namespace ?? ''}\u0000${attr.name.split(':').pop()!}`;
        if (expandedAttributes.has(expanded)) templateFail('invalid-xml', `duplicate expanded XML attribute: ${attr.name}`);
        expandedAttributes.add(expanded);
      }
      const colon = qualified.indexOf(':');
      let namespace: string | undefined;
      if (colon < 0) namespace = namespaces.get('');
      else {
        namespace = namespaces.get(qualified.slice(0, colon));
        if (namespace === undefined || namespace === '') templateFail('invalid-xml', `unbound XML element prefix: ${qualified}`);
      }
      tokens.push({ kind: 'tag', start, end, qualified, local, namespace, attrs, closing: false, selfClosing, depth });
      if (!selfClosing) stack.push({ qualified, depth, namespaces });
    }
  }
  if (stack.length !== 0) templateFail('invalid-xml', `unclosed XML tag in ${part}`);
  if (!rootSeen) templateFail('invalid-xml', `XML root element is missing in ${part}`);
  return tokens;
}

function attribute(token: XmlToken, name: string, namespace?: string): string | undefined {
  const wanted = name.toLowerCase();
  return token.attrs?.find(attr => {
    const local = attr.name.split(':').pop()!;
    return local === wanted && (namespace === undefined || attr.namespace === namespace);
  })?.value;
}

function elementRanges(tokens: readonly XmlToken[], local: string, namespace?: string): ElementRange[] {
  const ranges: ElementRange[] = [];
  const stack: number[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.kind !== 'tag' || token.local !== local) continue;
    if (token.closing) {
      const open = stack.pop();
      if (open === undefined) templateFail('invalid-xml', `unmatched ${local} close tag`);
      if (namespace === undefined || tokens[open]!.namespace === namespace) ranges.push({ open, close: index });
    } else if (token.selfClosing) {
      if (namespace === undefined || token.namespace === namespace) ranges.push({ open: index, close: index });
    } else {
      stack.push(index);
    }
  }
  if (stack.length !== 0) templateFail('invalid-xml', `unclosed ${local} element`);
  return ranges;
}

function uniqueName(value: string | undefined, label: string, fallback?: string): string {
  const name = value ?? fallback;
  if (name === undefined || name.length === 0 || name.length > 256 || /[\u0000-\u001f\u007f]/.test(name)) templateFail('invalid-xml', `${label} name is invalid`);
  return name;
}

function normalizeColor(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value.length === 0 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) templateFail('invalid-xml', 'ODP color value is invalid');
  if (/^#?[0-9a-fA-F]{6}$/.test(value)) return `#${value.replace('#', '').toUpperCase()}`;
  return value;
}

function boundedStyleValue(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (value.length === 0 || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) templateFail('invalid-xml', `ODP ${label} is invalid`);
  return value;
}

function decodeXmlBytes(bytes: Buffer, part: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    templateFail('invalid-xml', `ODP part is not valid UTF-8: ${part}`);
  }
}

function validateMimetype(bytes: Buffer): void {
  if (bytes.length < 30 || bytes.readUInt32LE(0) !== 0x04034b50) templateFail('invalid-package', 'ODP ZIP local header is missing');
  const flags = bytes.readUInt16LE(6);
  const method = bytes.readUInt16LE(8);
  const compressedSize = bytes.readUInt32LE(18);
  const size = bytes.readUInt32LE(22);
  const nameLength = bytes.readUInt16LE(26);
  const extraLength = bytes.readUInt16LE(28);
  if ((flags & 0x0009) !== 0 || method !== 0 || nameLength !== 8 || extraLength !== 0 || compressedSize !== size || size !== Buffer.byteLength(ODP_MIMETYPE)) {
    templateFail('invalid-package', 'ODP mimetype must be the first stored entry without extra fields');
  }
  const name = bytes.subarray(30, 30 + nameLength).toString('utf8');
  const data = bytes.subarray(30 + nameLength, 30 + nameLength + size).toString('utf8');
  if (name !== 'mimetype' || data !== ODP_MIMETYPE) templateFail('invalid-package', 'ODP mimetype entry is invalid');
}

function validateManifest(tokens: readonly XmlToken[]): void {
  const root = tokens.find(token => token.kind === 'tag' && !token.closing && token.depth === 1);
  if (!root || root.local !== 'manifest' || root.namespace !== NS_MANIFEST) templateFail('invalid-package', 'ODP manifest root is invalid');
  let rootEntry = false;
  const declared = new Set<string>();
  for (const range of elementRanges(tokens, 'file-entry', NS_MANIFEST)) {
    const token = tokens[range.open]!;
    const path = attribute(token, 'full-path', NS_MANIFEST);
    const mediaType = attribute(token, 'media-type', NS_MANIFEST);
    if (!path || !mediaType || path.length > 1024 || path.includes('\0') || path.includes('\\')) templateFail('invalid-package', 'ODP manifest file-entry is invalid');
    const canonical = path === '/' ? '/' : path.replace(/^\/+/, '').toLowerCase();
    if (declared.has(canonical)) templateFail('invalid-package', 'ODP manifest contains a duplicate file-entry');
    declared.add(canonical);
    if (canonical === '/') {
      if (rootEntry || mediaType !== ODP_MIMETYPE) templateFail('invalid-package', 'ODP root media type is duplicate or unsupported');
      rootEntry = true;
    }
  }
  if (!rootEntry) templateFail('invalid-package', 'ODP root media type is missing');
  for (const part of REQUIRED_PARTS) {
    if (part !== 'meta-inf/manifest.xml' && !declared.has(part)) templateFail('invalid-package', `ODP manifest part is missing: ${part}`);
  }
}

function styleProperties(tokens: readonly XmlToken[], range: ElementRange): { fontFamily?: string; fontSize?: string; color?: string; backgroundColor?: string } {
  const result: { fontFamily?: string; fontSize?: string; color?: string; backgroundColor?: string } = {};
  for (let index = range.open + 1; index < range.close; index++) {
    const token = tokens[index]!;
    if (token.kind !== 'tag' || token.closing) continue;
    if (token.local === 'text-properties' && token.namespace === NS_STYLE) {
      result.fontFamily = boundedStyleValue(attribute(token, 'font-family', NS_XSLFO), 'font family');
      result.fontSize = boundedStyleValue(attribute(token, 'font-size', NS_XSLFO), 'font size');
      result.color = normalizeColor(attribute(token, 'color', NS_XSLFO));
    }
    if ((token.local === 'drawing-page-properties' || token.local === 'page-layout-properties') && token.namespace === NS_STYLE) {
      result.backgroundColor = normalizeColor(attribute(token, 'background-color', NS_XSLFO));
    }
  }
  return result;
}

function analyzeContent(xml: string, budget: { tokens: number }, maxTokens: number, parsedTokens?: readonly XmlToken[]): ContentAnalysis {
  const tokens = parsedTokens ?? parseXml(xml, 'content.xml', budget, maxTokens);
  const root = tokens.find(token => token.kind === 'tag' && !token.closing && token.depth === 1);
  if (!root || root.local !== 'document-content' || root.namespace !== NS_OFFICE) templateFail('invalid-package', 'ODP content.xml root is invalid');
  const presentation = tokens.find(token => token.kind === 'tag' && !token.closing && token.local === 'presentation' && token.namespace === NS_OFFICE);
  if (!presentation) templateFail('invalid-presentation', 'ODP presentation element is missing');
  const slideRanges = elementRanges(tokens, 'page', NS_DRAW).filter(range => tokens[range.open]!.depth === presentation.depth + 1);
  const slides: ContentAnalysis['slides'] = [];
  const paragraphs: Paragraph[] = [];
  for (let slideOffset = 0; slideOffset < slideRanges.length; slideOffset++) {
    const range = slideRanges[slideOffset]!;
    const token = tokens[range.open]!;
    const index = slideOffset + 1;
    const name = uniqueName(attribute(token, 'name', NS_DRAW), 'ODP slide', `Slide ${index}`);
    const slideParagraphs: Paragraph[] = [];
    for (const paragraphRange of elementRanges(tokens.slice(range.open, range.close + 1), 'p', NS_TEXT)) {
      const open = range.open + paragraphRange.open;
      const close = range.open + paragraphRange.close;
      const paragraph = buildParagraph(xml, tokens, open, close, index);
      slideParagraphs.push(paragraph);
      paragraphs.push(paragraph);
    }
    const masterPageName = boundedStyleValue(attribute(token, 'master-page-name', NS_DRAW), 'master page name');
    const styleName = boundedStyleValue(attribute(token, 'style-name', NS_DRAW), 'slide style name');
    slides.push({ index, name, ...(masterPageName !== undefined ? { masterPageName } : {}), ...(styleName !== undefined ? { styleName } : {}), start: token.start, end: tokens[range.close]!.end, paragraphs: slideParagraphs });
  }
  return { slides, paragraphs };
}

function buildParagraph(xml: string, tokens: readonly XmlToken[], open: number, close: number, slideIndex: number): Paragraph {
  const openToken = tokens[open]!;
  const closeToken = tokens[close]!;
  const segments: TextSegment[] = [];
  let decodedLength = 0;
  for (let index = open + 1; index < close; index++) {
    const token = tokens[index]!;
    if (token.kind === 'text') {
      const decoded = decodeEntities(xml.slice(token.start, token.end), token.start);
      if (decoded.text.length === 0) continue;
      segments.push({ kind: 'literal', rawStart: token.start, rawEnd: token.end, decodedStart: decodedLength, decodedEnd: decodedLength + decoded.text.length, value: decoded.text, units: decoded.units });
      decodedLength += decoded.text.length;
      continue;
    }
    if (token.closing) continue;
    if (token.local === 's' && token.namespace === NS_TEXT && token.selfClosing) {
      const rawCount = attribute(token, 'c', NS_TEXT);
      const count = rawCount === undefined ? 1 : Number(rawCount);
      if (!Number.isInteger(count) || count < 1 || count > 65536) templateFail('invalid-xml', 'ODP text:s count is invalid');
      const value = ' '.repeat(count);
      const units = Array.from({ length: count }, () => ({ start: token.start, end: token.end }));
      segments.push({ kind: 'space', rawStart: token.start, rawEnd: token.end, decodedStart: decodedLength, decodedEnd: decodedLength + count, value, units });
      decodedLength += count;
    } else if ((token.local === 'tab' || token.local === 'line-break') && token.namespace === NS_TEXT && token.selfClosing) {
      const value = token.local === 'tab' ? '\t' : '\n';
      segments.push({ kind: token.local === 'tab' ? 'tab' : 'break', rawStart: token.start, rawEnd: token.end, decodedStart: decodedLength, decodedEnd: decodedLength + 1, value, units: [{ start: token.start, end: token.end }] });
      decodedLength++;
    }
  }
  return { start: openToken.start, end: closeToken.end, slideIndex, segments, text: segments.map(segment => segment.value).join('') };
}

function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeXmlAttribute(value: string): string {
  return escapeXmlText(value).replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function rewriteAttributes(
  xml: string,
  tokens: readonly XmlToken[],
  rewrite: (token: XmlToken, attr: XmlAttribute) => string | undefined,
): string {
  const edits: RawEdit[] = [];
  const pattern = /([A-Za-z_][\w:.-]*)(\s*=\s*)(["'])([\s\S]*?)\3/g;
  for (const token of tokens) {
    if (token.kind !== 'tag' || token.closing || !token.attrs) continue;
    const raw = xml.slice(token.start, token.end);
    let attrIndex = 0;
    for (let match = pattern.exec(raw); match; match = pattern.exec(raw)) {
      const attr = token.attrs[attrIndex++];
      if (!attr) instantiationFail('invalid-output', 'ODP XML attribute evidence is inconsistent');
      const replacement = rewrite(token, attr);
      if (replacement === undefined || replacement === attr.value) continue;
      const valueStart = token.start + match.index + match[1].length + match[2].length + 1;
      edits.push({ start: valueStart, end: valueStart + match[4].length, text: escapeXmlAttribute(replacement) });
    }
  }
  return applyEdits(xml, edits);
}

function replacementEdits(paragraph: Paragraph, start: number, end: number, replacement: string): RawEdit[] {
  const edits: RawEdit[] = [];
  let first = true;
  for (const segment of paragraph.segments) {
    if (segment.decodedEnd <= start || segment.decodedStart >= end) continue;
    const localStart = Math.max(start, segment.decodedStart) - segment.decodedStart;
    const localEnd = Math.min(end, segment.decodedEnd) - segment.decodedStart;
    const inserted = first ? escapeXmlText(replacement) : '';
    first = false;
    if (segment.kind === 'literal') {
      const rawStart = segment.units[localStart]!.start;
      const rawEnd = segment.units[localEnd - 1]!.end;
      edits.push({ start: rawStart, end: rawEnd, text: inserted });
    } else if (segment.kind === 'space') {
      const outside = ' '.repeat(localStart + segment.value.length - localEnd);
      edits.push({ start: segment.rawStart, end: segment.rawEnd, text: inserted + outside });
    } else {
      edits.push({ start: segment.rawStart, end: segment.rawEnd, text: inserted });
    }
  }
  if (first) templateFail('invalid-xml', 'matched ODP paragraph has no replaceable text');
  return edits;
}

function applyEdits(xml: string, edits: readonly RawEdit[]): string {
  let output = xml;
  for (const edit of [...edits].sort((left, right) => right.start - left.start || right.end - left.end)) {
    if (edit.start < 0 || edit.end < edit.start || edit.end > output.length) templateFail('invalid-xml', 'ODP replacement edit is outside the XML part');
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  }
  return output;
}

function applyReplacementRules(
  contentXml: string,
  rules: ReadonlyArray<{ from: string; to: string; all: boolean; slide?: number }>,
): { xml: string; evidence: OdpWorkedExampleInstantiation['replacements'] } {
  const replacementEvidence: OdpWorkedExampleInstantiation['replacements'] = [];
  let xml = contentXml;
  for (const rule of rules) {
    let analysis: ContentAnalysis;
    try {
      analysis = analyzeContent(xml, { tokens: 0 }, 2_000_000);
    } catch (error) {
      instantiationFail('invalid-package', error instanceof Error ? error.message : 'invalid ODP content.xml');
    }
    if (rule.slide !== undefined && rule.slide > analysis.slides.length) {
      instantiationFail('invalid-options', 'replacement slide is outside the presentation');
    }
    const matches: Array<{ paragraph: Paragraph; start: number; end: number; slide: string }> = [];
    for (const paragraph of analysis.paragraphs) {
      if (rule.slide !== undefined && paragraph.slideIndex !== rule.slide) continue;
      let cursor = 0;
      for (;;) {
        const start = paragraph.text.indexOf(rule.from, cursor);
        if (start < 0) break;
        const end = start + rule.from.length;
        if (start > 0 && end < paragraph.text.length) {
          const before = paragraph.text.charCodeAt(start - 1);
          const after = paragraph.text.charCodeAt(end);
          const startLow = paragraph.text.charCodeAt(start);
          const endLow = paragraph.text.charCodeAt(end - 1);
          if ((before >= 0xd800 && before <= 0xdbff && startLow >= 0xdc00 && startLow <= 0xdfff) || (endLow >= 0xd800 && endLow <= 0xdbff && after >= 0xdc00 && after <= 0xdfff)) {
            instantiationFail('invalid-options', 'replacement must not split a surrogate pair');
          }
        }
        matches.push({ paragraph, start, end, slide: analysis.slides[paragraph.slideIndex - 1]!.name });
        cursor = end;
      }
    }
    if (matches.length === 0) instantiationFail('match-not-found', `replacement source was not found: ${rule.from}`);
    if (!rule.all && matches.length > 1) instantiationFail('ambiguous-match', `replacement source is ambiguous: ${rule.from}`);
    const edits: RawEdit[] = [];
    for (const match of matches) edits.push(...replacementEdits(match.paragraph, match.start, match.end, rule.to));
    xml = applyEdits(xml, edits);
    replacementEvidence.push({ from: rule.from, occurrences: matches.length, slides: [...new Set(matches.map(match => match.slide))] });
  }
  return { xml, evidence: replacementEvidence };
}

function zipStored(entries: ReadonlyArray<{ name: string; data: Buffer }>): Buffer {
  if (entries.length === 0 || entries.length > 4096) instantiationFail('output-limit', 'ODP output entry count is outside its limit');
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    if (name.length > 0xffff || entry.data.length > 0xffffffff) instantiationFail('output-limit', 'ODP output entry is too large');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc32(entry.data), 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc32(entry.data), 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, entry.data);
    centrals.push(central, name);
    offset += local.length + name.length + entry.data.length;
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

export async function extractOdpWorkedExampleTemplate(
  bytes: Uint8Array,
  options: OdpWorkedExampleTemplateOptions = {},
): Promise<OdpWorkedExampleTemplate> {
  const validated = validateTemplateOptions(options);
  if (!(bytes instanceof Uint8Array)) templateFail('invalid-input', 'ODP worked example must be Uint8Array bytes');
  if (bytes.length === 0 || bytes.length > validated.maxBytes) templateFail('invalid-input', 'ODP worked example byte size is outside its limit');
  const snapshot = Buffer.from(bytes);
  validateMimetype(snapshot);
  let entries: OfficePackageEntry[];
  try {
    entries = openOfficePackage(snapshot).entries();
  } catch (error) {
    templateFail('invalid-package', error instanceof Error ? error.message : 'invalid ODP package');
  }
  const byName = new Map(entries.map(entry => [entry.name.toLowerCase(), entry]));
  for (const part of REQUIRED_PARTS) if (!byName.has(part)) templateFail('missing-part', `required ODP part is missing: ${part}`);
  const budget = { tokens: 0 };
  const contentBytes = byName.get('content.xml')!.data;
  const stylesBytes = byName.get('styles.xml')!.data;
  const manifestBytes = byName.get('meta-inf/manifest.xml')!.data;
  const contentXml = decodeXmlBytes(contentBytes, 'content.xml');
  const stylesXml = decodeXmlBytes(stylesBytes, 'styles.xml');
  const manifestXml = decodeXmlBytes(manifestBytes, 'META-INF/manifest.xml');
  const contentTokens = parseXml(contentXml, 'content.xml', budget, validated.maxXmlTokens);
  const stylesTokens = parseXml(stylesXml, 'styles.xml', budget, validated.maxXmlTokens);
  const manifestTokens = parseXml(manifestXml, 'META-INF/manifest.xml', budget, validated.maxXmlTokens);
  const stylesRoot = stylesTokens.find(token => token.kind === 'tag' && !token.closing && token.depth === 1);
  if (!stylesRoot || stylesRoot.local !== 'document-styles' || stylesRoot.namespace !== NS_OFFICE) templateFail('invalid-package', 'ODP styles.xml root is invalid');
  validateManifest(manifestTokens);

  const analysis = analyzeContent(contentXml, budget, validated.maxXmlTokens, contentTokens);
  if (analysis.slides.length === 0) templateFail('invalid-presentation', 'ODP presentation has no slides');
  if (analysis.slides.length > validated.maxSlides) templateFail('slide-limit', 'ODP slide limit exceeded');

  const masterPages: OdpTemplateMasterPage[] = [];
  const masterNames = new Set<string>();
  for (const range of elementRanges(contentTokens, 'master-page', NS_STYLE)) {
    const token = contentTokens[range.open]!;
    const name = uniqueName(attribute(token, 'name', NS_STYLE), 'ODP master page');
    if (masterNames.has(name)) templateFail('invalid-presentation', `duplicate ODP master page: ${name}`);
    masterNames.add(name);
    const layoutName = boundedStyleValue(attribute(token, 'page-layout-name', NS_STYLE), 'page layout name');
    masterPages.push({ name, ...(layoutName !== undefined ? { layoutName } : {}) });
    if (masterPages.length > validated.maxMasters) templateFail('master-limit', 'ODP master page limit exceeded');
  }

  const layouts: OdpTemplatePageLayout[] = [];
  const layoutNames = new Set<string>();
  for (const range of elementRanges(stylesTokens, 'page-layout', NS_STYLE)) {
    const token = stylesTokens[range.open]!;
    const name = uniqueName(attribute(token, 'name', NS_STYLE), 'ODP page layout');
    if (layoutNames.has(name)) templateFail('invalid-presentation', `duplicate ODP page layout: ${name}`);
    layoutNames.add(name);
    const properties = styleProperties(stylesTokens, range);
    let width: string | undefined;
    let height: string | undefined;
    for (let index = range.open + 1; index < range.close; index++) {
      const candidate = stylesTokens[index]!;
      if (candidate.kind !== 'tag' || candidate.closing || candidate.local !== 'page-layout-properties' || candidate.namespace !== NS_STYLE) continue;
      width = boundedStyleValue(attribute(candidate, 'page-width', NS_XSLFO), 'page width');
      height = boundedStyleValue(attribute(candidate, 'page-height', NS_XSLFO), 'page height');
    }
    layouts.push({ name, ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}), ...(properties.backgroundColor !== undefined ? { backgroundColor: properties.backgroundColor } : {}) });
    if (layouts.length > validated.maxMasters * 4) templateFail('layout-limit', 'ODP page layout limit exceeded');
  }

  const styles: OdpTemplateStyle[] = [];
  const styleNames = new Set<string>();
  for (const [tokens, label] of [[contentTokens, 'content.xml'], [stylesTokens, 'styles.xml']] as const) {
    for (const range of elementRanges(tokens, 'style', NS_STYLE)) {
      const token = tokens[range.open]!;
      const name = uniqueName(attribute(token, 'name', NS_STYLE), `ODP style in ${label}`);
      if (styleNames.has(name)) templateFail('invalid-presentation', `duplicate ODP style: ${name}`);
      styleNames.add(name);
      const family = boundedStyleValue(attribute(token, 'family', NS_STYLE), 'style family');
      const parentStyleName = boundedStyleValue(attribute(token, 'parent-style-name', NS_STYLE), 'parent style name');
      const properties = styleProperties(tokens, range);
      styles.push({ name, ...(family !== undefined ? { family } : {}), ...(parentStyleName !== undefined ? { parentStyleName } : {}), ...properties });
      if (styles.length > validated.maxStyles) templateFail('style-limit', 'ODP style limit exceeded');
    }
  }

  for (const master of masterPages) {
    if (master.layoutName !== undefined && !layoutNames.has(master.layoutName)) templateFail('invalid-presentation', `ODP master page references a missing layout: ${master.layoutName}`);
  }
  for (const slide of analysis.slides) {
    if (slide.masterPageName !== undefined && !masterNames.has(slide.masterPageName)) templateFail('invalid-presentation', `ODP slide references a missing master page: ${slide.masterPageName}`);
    if (slide.styleName !== undefined && !styleNames.has(slide.styleName)) templateFail('invalid-presentation', `ODP slide references a missing style: ${slide.styleName}`);
  }
  for (const style of styles) {
    if (style.parentStyleName !== undefined && !styleNames.has(style.parentStyleName)) templateFail('invalid-presentation', `ODP style references a missing parent style: ${style.parentStyleName}`);
  }

  const fonts: string[] = [];
  const fontNames = new Set<string>();
  const addFont = (value: string | undefined): void => {
    const font = boundedStyleValue(value, 'font family');
    if (font === undefined || fontNames.has(font)) return;
    fontNames.add(font);
    fonts.push(font);
    if (fonts.length > validated.maxFonts) templateFail('font-limit', 'ODP font limit exceeded');
  };
  for (const style of styles) addFont(style.fontFamily);
  for (const range of elementRanges(stylesTokens, 'font-face', NS_STYLE)) {
    const token = stylesTokens[range.open]!;
    addFont(attribute(token, 'name', NS_STYLE) ?? attribute(token, 'font-family', NS_XSLFO));
  }

  const colors: string[] = [];
  const colorValues = new Set<string>();
  const addColor = (value: string | undefined): void => {
    const color = normalizeColor(value);
    if (color === undefined || colorValues.has(color)) return;
    colorValues.add(color);
    colors.push(color);
    if (colors.length > validated.maxColors) templateFail('color-limit', 'ODP color limit exceeded');
  };
  for (const style of styles) {
    addColor(style.color);
    addColor(style.backgroundColor);
  }
  for (const layout of layouts) addColor(layout.backgroundColor);

  return {
    schemaVersion: 1,
    source: validated.source,
    automaticApplication: false,
    package: {
      sha256: createHash('sha256').update(snapshot).digest('hex'),
      bytes: snapshot.length,
      entryCount: entries.length,
      slideCount: analysis.slides.length,
      masterCount: masterPages.length,
      layoutCount: layouts.length,
      styleCount: styles.length,
    },
    masterPages,
    layouts,
    styles,
    slides: analysis.slides.map(slide => ({ index: slide.index, name: slide.name, ...(slide.masterPageName !== undefined ? { masterPageName: slide.masterPageName } : {}), ...(slide.styleName !== undefined ? { styleName: slide.styleName } : {}), paragraphs: slide.paragraphs.map(paragraph => paragraph.text) })),
    fonts,
    colors,
    parts: entries.map(entry => ({ part: entry.name, bytes: entry.data.length, sha256: createHash('sha256').update(entry.data).digest('hex') })),
  };
}

function validateInstantiationOptions(options: OdpWorkedExampleInstantiationOptions): { source: string; replacements: Array<{ from: string; to: string; all: boolean; slide?: number }>; maxOutputBytes: number } {
  if (!options || typeof options !== 'object' || Array.isArray(options)) instantiationFail('invalid-options', 'options must be an object');
  const allowed = new Set(['source', 'replacements', 'maxOutputBytes']);
  for (const key of Object.keys(options)) if (!allowed.has(key)) instantiationFail('invalid-options', `unknown option: ${key}`);
  const source = options.source ?? 'odp-worked-example-instantiated';
  if (typeof source !== 'string' || source.trim() === '' || source.trim() !== source || source.length > 128 || /[\u0000-\u001f\u007f]/.test(source)) {
    instantiationFail('invalid-options', 'source must be a trimmed bounded string without control characters');
  }
  if (!Array.isArray(options.replacements) || options.replacements.length < 1 || options.replacements.length > 256) instantiationFail('invalid-options', 'replacements must contain between 1 and 256 rules');
  const fromValues = new Set<string>();
  const replacements = options.replacements.map(rule => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) instantiationFail('invalid-options', 'replacement rule must be an object');
    for (const key of Object.keys(rule)) if (!['from', 'to', 'all', 'slide'].includes(key)) instantiationFail('invalid-options', `unknown replacement option: ${key}`);
    if (typeof rule.from !== 'string' || rule.from.length === 0 || rule.from.length > 4096 || !validXmlText(rule.from)) instantiationFail('invalid-options', 'replacement from must be non-empty bounded XML text');
    if (typeof rule.to !== 'string' || rule.to.length > 16384 || !validXmlText(rule.to)) instantiationFail('invalid-options', 'replacement to must be bounded XML text');
    if (fromValues.has(rule.from)) instantiationFail('invalid-options', `duplicate replacement source: ${rule.from}`);
    fromValues.add(rule.from);
    if (rule.all !== undefined && typeof rule.all !== 'boolean') instantiationFail('invalid-options', 'replacement all must be boolean');
    if (rule.slide !== undefined && (typeof rule.slide !== 'number' || !Number.isInteger(rule.slide) || rule.slide < 1 || rule.slide > 128)) instantiationFail('invalid-options', 'replacement slide must be an integer between 1 and 128');
    return { from: rule.from, to: rule.to, all: rule.all ?? false, ...(rule.slide !== undefined ? { slide: rule.slide } : {}) };
  });
  const maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
  if (typeof maxOutputBytes !== 'number' || !Number.isInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > MAX_OUTPUT_BYTES) instantiationFail('invalid-options', `maxOutputBytes must be an integer between 1 and ${MAX_OUTPUT_BYTES}`);
  return { source, replacements, maxOutputBytes };
}

export async function instantiateOdpWorkedExample(
  bytes: Uint8Array,
  options: OdpWorkedExampleInstantiationOptions,
): Promise<OdpWorkedExampleInstantiation> {
  const validated = validateInstantiationOptions(options);
  if (!(bytes instanceof Uint8Array)) instantiationFail('invalid-input', 'ODP worked example must be Uint8Array bytes');
  if (bytes.length === 0 || bytes.length > MAX_ARCHIVE_BYTES) instantiationFail('invalid-input', 'ODP worked example byte size is outside its limit');
  const snapshot = Buffer.from(bytes);
  let template: OdpWorkedExampleTemplate;
  let entries: OfficePackageEntry[];
  try {
    template = await extractOdpWorkedExampleTemplate(snapshot);
    entries = openOfficePackage(snapshot).entries();
  } catch (error) {
    if (error instanceof OdpWorkedExampleInstantiationError) throw error;
    instantiationFail('invalid-package', error instanceof Error ? error.message : 'invalid ODP package');
  }
  const contentEntry = entries.find(entry => entry.name.toLowerCase() === 'content.xml')!;
  let contentXml = contentEntry.data.toString('utf8');
  const replaced = applyReplacementRules(contentXml, validated.replacements);
  contentXml = replaced.xml;
  const replacementEvidence = replaced.evidence;

  const changed = new Map<string, Buffer>();
  const contentAfter = Buffer.from(contentXml, 'utf8');
  if (!contentAfter.equals(contentEntry.data)) changed.set(contentEntry.name, contentAfter);
  const outputEntries = entries.map(entry => ({ name: entry.name, data: changed.get(entry.name) ?? entry.data }));
  const output = zipStored(outputEntries);
  if (output.length > validated.maxOutputBytes) instantiationFail('output-limit', 'ODP output byte limit exceeded');
  try {
    await extractOdpWorkedExampleTemplate(output, { source: validated.source });
  } catch (error) {
    instantiationFail('invalid-output', error instanceof Error ? error.message : 'invalid ODP output');
  }
  const changedParts: OdpWorkedExampleChangedPart[] = [];
  for (const entry of entries) {
    const after = changed.get(entry.name);
    if (!after) continue;
    changedParts.push({ part: entry.name, beforeBytes: entry.data.length, afterBytes: after.length, beforeSha256: createHash('sha256').update(entry.data).digest('hex'), afterSha256: createHash('sha256').update(after).digest('hex') });
  }
  return {
    schemaVersion: 1,
    source: validated.source,
    bytes: output,
    package: {
      sourceSha256: createHash('sha256').update(snapshot).digest('hex'),
      sourceBytes: snapshot.length,
      sha256: createHash('sha256').update(output).digest('hex'),
      bytes: output.length,
      entryCount: entries.length,
    },
    replacements: replacementEvidence,
    changedParts,
    unchangedPartCount: entries.length - changedParts.length,
  };
}

function validateSlideOptions(options: OdpWorkedExampleSlideOptions): {
  source: string;
  templateSlide: number;
  slideName?: string;
  replacements: Array<{ from: string; to: string; all: boolean }>;
  maxOutputBytes: number;
} {
  if (!options || typeof options !== 'object' || Array.isArray(options)) instantiationFail('invalid-options', 'options must be an object');
  const allowed = new Set(['source', 'templateSlide', 'slideName', 'replacements', 'maxOutputBytes']);
  for (const key of Object.keys(options)) if (!allowed.has(key)) instantiationFail('invalid-options', `unknown option: ${key}`);
  const source = options.source ?? 'odp-worked-example-slide';
  if (typeof source !== 'string' || source.trim() === '' || source.trim() !== source || source.length > 128 || /[\u0000-\u001f\u007f]/.test(source)) {
    instantiationFail('invalid-options', 'source must be a trimmed bounded string without control characters');
  }
  if (typeof options.templateSlide !== 'number' || !Number.isInteger(options.templateSlide) || options.templateSlide < 1 || options.templateSlide > 128) {
    instantiationFail('invalid-options', 'templateSlide must be an integer between 1 and 128');
  }
  if (options.slideName !== undefined && (typeof options.slideName !== 'string' || options.slideName.length === 0 || options.slideName.length > 256 || !validXmlText(options.slideName) || /[\u0000-\u001f\u007f]/.test(options.slideName))) {
    instantiationFail('invalid-options', 'slideName must be non-empty bounded XML text without control characters');
  }
  const rawReplacements = options.replacements ?? [];
  if (!Array.isArray(rawReplacements) || rawReplacements.length > 256) instantiationFail('invalid-options', 'replacements must contain between 0 and 256 rules');
  const fromValues = new Set<string>();
  const replacements = rawReplacements.map(rule => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) instantiationFail('invalid-options', 'replacement rule must be an object');
    for (const key of Object.keys(rule)) if (!['from', 'to', 'all'].includes(key)) instantiationFail('invalid-options', `unknown replacement option: ${key}`);
    if (typeof rule.from !== 'string' || rule.from.length === 0 || rule.from.length > 4096 || !validXmlText(rule.from)) instantiationFail('invalid-options', 'replacement from must be non-empty bounded XML text');
    if (typeof rule.to !== 'string' || rule.to.length > 16384 || !validXmlText(rule.to)) instantiationFail('invalid-options', 'replacement to must be bounded XML text');
    if (fromValues.has(rule.from)) instantiationFail('invalid-options', `duplicate replacement source: ${rule.from}`);
    fromValues.add(rule.from);
    if (rule.all !== undefined && typeof rule.all !== 'boolean') instantiationFail('invalid-options', 'replacement all must be boolean');
    return { from: rule.from, to: rule.to, all: rule.all ?? false };
  });
  const maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
  if (typeof maxOutputBytes !== 'number' || !Number.isInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > MAX_OUTPUT_BYTES) {
    instantiationFail('invalid-options', `maxOutputBytes must be an integer between 1 and ${MAX_OUTPUT_BYTES}`);
  }
  return { source, templateSlide: options.templateSlide, replacements, maxOutputBytes, ...(options.slideName !== undefined ? { slideName: options.slideName } : {}) };
}

function nextSlideName(templateName: string, index: number, used: ReadonlySet<string>): string {
  const base = templateName.length <= 249 ? `${templateName} Copy` : `Slide ${index}`;
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    const tail = ` Copy ${suffix++}`;
    candidate = `${base.length + tail.length <= 256 ? base : `Slide ${index}`}${tail}`;
  }
  return candidate;
}

export async function appendOdpWorkedExampleSlide(
  bytes: Uint8Array,
  options: OdpWorkedExampleSlideOptions,
): Promise<OdpWorkedExampleSlideInstantiation> {
  const validated = validateSlideOptions(options);
  if (!(bytes instanceof Uint8Array)) instantiationFail('invalid-input', 'ODP worked example must be Uint8Array bytes');
  if (bytes.length === 0 || bytes.length > MAX_ARCHIVE_BYTES) instantiationFail('invalid-input', 'ODP worked example byte size is outside its limit');
  const snapshot = Buffer.from(bytes);
  let template: OdpWorkedExampleTemplate;
  let entries: OfficePackageEntry[];
  try {
    template = await extractOdpWorkedExampleTemplate(snapshot);
    entries = openOfficePackage(snapshot).entries();
  } catch (error) {
    if (error instanceof OdpWorkedExampleInstantiationError) throw error;
    instantiationFail('invalid-package', error instanceof Error ? error.message : 'invalid ODP package');
  }
  if (validated.templateSlide > template.slides.length) instantiationFail('invalid-options', 'templateSlide is outside the presentation');
  if (template.slides.length >= 128) instantiationFail('output-limit', 'ODP output cannot exceed 128 slides');
  const contentEntry = entries.find(entry => entry.name.toLowerCase() === 'content.xml')!;
  const contentXml = contentEntry.data.toString('utf8');
  let tokens: XmlToken[];
  let analysis: ContentAnalysis;
  let presentationClose: XmlToken;
  try {
    tokens = parseXml(contentXml, 'content.xml', { tokens: 0 }, 2_000_000);
    analysis = analyzeContent(contentXml, { tokens: 0 }, 2_000_000, tokens);
    const presentations = elementRanges(tokens, 'presentation', NS_OFFICE);
    if (presentations.length !== 1) instantiationFail('invalid-presentation', 'ODP presentation element is not unique');
    presentationClose = tokens[presentations[0]!.close]!;
  } catch (error) {
    if (error instanceof OdpWorkedExampleInstantiationError) throw error;
    instantiationFail('invalid-package', error instanceof Error ? error.message : 'invalid ODP content.xml');
  }
  const target = analysis.slides[validated.templateSlide - 1]!;
  const usedNames = new Set(analysis.slides.map(slide => slide.name));
  const slideName = validated.slideName ?? nextSlideName(target.name, template.slides.length + 1, usedNames);
  if (usedNames.has(slideName)) instantiationFail('invalid-options', `duplicate ODP slide name: ${slideName}`);
  const usedIds = new Map<string, Set<string>>();
  for (const token of tokens) {
    for (const attr of token.attrs ?? []) {
      if (attr.namespace === undefined || attr.name.split(':').pop() !== 'id') continue;
      const values = usedIds.get(attr.namespace) ?? new Set<string>();
      values.add(attr.value);
      usedIds.set(attr.namespace, values);
    }
  }
  const cloneTokens = tokens
    .filter(token => token.start >= target.start && token.end <= target.end)
    .map(token => ({ ...token, start: token.start - target.start, end: token.end - target.end }));
  let idCounter = 0;
  const slideIndex = template.slides.length + 1;
  const clone = rewriteAttributes(contentXml.slice(target.start, target.end), cloneTokens, (token, attr) => {
    const local = attr.name.split(':').pop()!;
    if (token.start === 0 && attr.namespace === NS_DRAW && local === 'name') return slideName;
    if (attr.namespace !== undefined && local === 'id') {
      const values = usedIds.get(attr.namespace)!;
      let candidate: string;
      do candidate = `dsh-slide-${slideIndex}-${++idCounter}`; while (values.has(candidate));
      return candidate;
    }
    return undefined;
  });
  let contentAfter = `${contentXml.slice(0, presentationClose.start)}\n    ${clone}\n  ${contentXml.slice(presentationClose.start)}`;
  const replaced = applyReplacementRules(contentAfter, validated.replacements.map(rule => ({ ...rule, slide: slideIndex })));
  contentAfter = replaced.xml;
  const contentAfterBytes = Buffer.from(contentAfter, 'utf8');
  const changed = new Map<string, Buffer>();
  if (!contentAfterBytes.equals(contentEntry.data)) changed.set(contentEntry.name, contentAfterBytes);
  const outputEntries = entries.map(entry => ({ name: entry.name, data: changed.get(entry.name) ?? entry.data }));
  const output = zipStored(outputEntries);
  if (output.length > validated.maxOutputBytes) instantiationFail('output-limit', 'ODP output byte limit exceeded');
  try {
    const verified = await extractOdpWorkedExampleTemplate(output, { source: validated.source });
    if (verified.slides.length !== slideIndex || verified.slides.at(-1)?.name !== slideName) {
      instantiationFail('invalid-output', 'ODP output slide synthesis evidence is inconsistent');
    }
  } catch (error) {
    if (error instanceof OdpWorkedExampleInstantiationError) throw error;
    instantiationFail('invalid-output', error instanceof Error ? error.message : 'invalid ODP output');
  }
  const changedParts: OdpWorkedExampleChangedPart[] = [];
  for (const entry of entries) {
    const after = changed.get(entry.name);
    if (!after) continue;
    changedParts.push({ part: entry.name, beforeBytes: entry.data.length, afterBytes: after.length, beforeSha256: createHash('sha256').update(entry.data).digest('hex'), afterSha256: createHash('sha256').update(after).digest('hex') });
  }
  return {
    schemaVersion: 1,
    source: validated.source,
    bytes: output,
    package: {
      sourceSha256: createHash('sha256').update(snapshot).digest('hex'),
      sourceBytes: snapshot.length,
      sha256: createHash('sha256').update(output).digest('hex'),
      bytes: output.length,
      entryCount: entries.length,
    },
    slide: {
      index: slideIndex,
      name: slideName,
      templateSlide: validated.templateSlide,
      ...(target.masterPageName !== undefined ? { masterPageName: target.masterPageName } : {}),
      ...(target.styleName !== undefined ? { styleName: target.styleName } : {}),
    },
    replacements: replaced.evidence,
    changedParts,
    unchangedPartCount: entries.length - changedParts.length,
  };
}
