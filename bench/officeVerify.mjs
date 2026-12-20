import { inflateRawSync } from 'node:zlib';
import path from 'node:path';

const HARD_MAX_ARCHIVE = 64 * 1024 * 1024;
const HARD_MAX_ENTRY = 16 * 1024 * 1024;
const HARD_MAX_TEXT = 16 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const MAX_XML_EVENTS = 2_000_000;
const MAX_XML_ATTRIBUTES = 20_000;
const MAX_MCE_NAMESPACES = 4_096;
const MAX_XML_DEPTH = 512;
const MAX_SHARED_STRINGS = 100_000;
const MAX_SELECTED_PARTS = 256;
const MAX_SELECTED_BYTES = 64 * 1024 * 1024;
const NS_SPREADSHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NS_PRESENTATION = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_CONTENT_TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types';
const OFFICE_MAIN_CONTENT_TYPES = {
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
};
const NS_OFFICE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SPREADSHEET_NAMESPACES = [NS_SPREADSHEET, 'http://purl.oclc.org/ooxml/spreadsheetml/main'];
const WORD_NAMESPACES = [NS_WORD, 'http://purl.oclc.org/ooxml/wordprocessingml/main'];
const PRESENTATION_NAMESPACES = [NS_PRESENTATION, 'http://purl.oclc.org/ooxml/presentationml/main'];
const DRAWING_NAMESPACES = [NS_DRAWING, 'http://purl.oclc.org/ooxml/drawingml/main'];
const OFFICE_RELATIONSHIP_NAMESPACES = [NS_OFFICE_RELATIONSHIPS, 'http://purl.oclc.org/ooxml/officeDocument/relationships'];
const OFFICE_DOCUMENT_RELATIONSHIP_TYPES = new Set(OFFICE_RELATIONSHIP_NAMESPACES.map(ns => `${ns}/officeDocument`));
const SHEET_RELATIONSHIP_TYPES = new Set(OFFICE_RELATIONSHIP_NAMESPACES.flatMap(ns => ['worksheet', 'chartsheet', 'dialogsheet', 'macrosheet'].map(kind => `${ns}/${kind}`)));
const WORKSHEET_RELATIONSHIP_TYPES = new Set(OFFICE_RELATIONSHIP_NAMESPACES.map(ns => `${ns}/worksheet`));
const SHARED_STRINGS_RELATIONSHIP_TYPES = new Set(OFFICE_RELATIONSHIP_NAMESPACES.map(ns => `${ns}/sharedStrings`));
const SLIDE_RELATIONSHIP_TYPES = new Set(OFFICE_RELATIONSHIP_NAMESPACES.map(ns => `${ns}/slide`));
const NS_MARKUP_COMPATIBILITY = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const OFFICE_EXTENSIONS = new Set(['.xlsx', '.docx', '.pptx']);
const CONTENT_TYPES_CONTENT_TYPE = 'application/vnd.openxmlformats-package.content-types+xml';
const RELATIONSHIPS_CONTENT_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';
const WORKSHEET_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
const SHARED_STRINGS_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml';
const SLIDE_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
const SUPPORTED_NAMESPACES = new Set([
  ...SPREADSHEET_NAMESPACES, ...WORD_NAMESPACES, ...PRESENTATION_NAMESPACES, ...DRAWING_NAMESPACES,
  ...OFFICE_RELATIONSHIP_NAMESPACES, NS_RELATIONSHIPS, NS_CONTENT_TYPES, NS_MARKUP_COMPATIBILITY,
  'http://www.w3.org/XML/1998/namespace',
]);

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
function corrupt(message) { throw new Error(`Office 核查包损坏:${message}`); }
function need(buffer, offset, length, label) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || length < 0 || offset < 0 || offset + length > buffer.length) {
    corrupt(`${label} 越界(offset=${offset},size=${length},file=${buffer.length})`);
  }
}
function u16(buffer, offset, label) { need(buffer, offset, 2, label); return buffer.readUInt16LE(offset); }
function u32(buffer, offset, label) { need(buffer, offset, 4, label); return buffer.readUInt32LE(offset); }
function localName(name) { return name.split(':').at(-1); }
function decodeUtf8(buffer, label) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { corrupt(`${label} 不是合法 UTF-8`); }
}
function decodeXmlEntities(value) {
  const tokenPattern = /&(?:#x[0-9A-Fa-f]+|#[0-9]+|amp|lt|gt|quot|apos);/g;
  if (value.replace(tokenPattern, '').includes('&')) corrupt('XML 含未转义或未知实体');
  return value.replace(tokenPattern, token => {
    if (token.startsWith('&#')) {
      const hex = token[2] === 'x' || token[2] === 'X';
      const cp = Number.parseInt(token.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
      if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) || (cp < 0x20 && cp !== 9 && cp !== 10 && cp !== 13) || cp === 0xfffe || cp === 0xffff) corrupt(`非法 XML 码点 U+${cp.toString(16)}`);
      return String.fromCodePoint(cp);
    }
    return { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" }[token];
  });
}
function decodeXString(value = '') {
  return value.replace(/_x005F_|_x[0-9A-Fa-f]{4}_/g, token => {
    if (token === '_x005F_') return '_';
    return String.fromCharCode(Number.parseInt(token.slice(2, -1), 16));
  });
}
function validName(name) {
  return /^[A-Za-z_\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD][A-Za-z0-9_.\-\u00B7\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0300-\u036F\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u203F-\u2040\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD]*$/u.test(name);
}
function validQName(name) {
  const parts = name.split(':');
  return parts.length <= 2 && parts.every(validName);
}
function isXmlSpace(value) {
  return value === ' ' || value === '\t' || value === '\n' || value === '\r';
}
function markupNamespaces(value, namespaces, label, attributeName) {
  const result = new Set();
  const text = value ?? '';
  let pos = 0;
  let tokens = 0;
  while (pos < text.length) {
    while (pos < text.length && isXmlSpace(text[pos])) pos++;
    if (pos === text.length) break;
    const start = pos;
    while (pos < text.length && !isXmlSpace(text[pos])) pos++;
    if (++tokens > MAX_MCE_NAMESPACES) corrupt(`${label} ${attributeName} 令牌数超过 ${MAX_MCE_NAMESPACES}`);
    const prefix = text.slice(start, pos);
    if (!validName(prefix) || prefix.includes(':')) corrupt(`${label} ${attributeName} 前缀非法 ${JSON.stringify(prefix.slice(0, 80))}`);
    const namespace = namespaces.get(prefix);
    if (!namespace) corrupt(`${label} ${attributeName} 前缀未声明 ${JSON.stringify(prefix.slice(0, 80))}`);
    result.add(namespace);
  }
  return result;
}

function canonicalPartName(name) {
  return name.replace(/[A-Z]/g, ch => ch.toLowerCase());
}
function validatePartName(name, label, { absolute = false, dotSegments = false } = {}) {
  let part = name;
  if (absolute && part.startsWith('/')) part = part.slice(1);
  if (
    !part || part.startsWith('/') || part.includes('\\') || /[?#\s]/.test(part) ||
    /^[A-Za-z][A-Za-z0-9+.-]*:/.test(part) || /%(?![0-9A-Fa-f]{2})/.test(part)
  ) corrupt(`${label} 非法 ${JSON.stringify(name)}`);
  const segments = part.split('/');
  if (segments.some(segment => !segment || (!dotSegments && (segment === '.' || segment === '..')) || (part !== '[Content_Types].xml' && !/^(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2})*$/.test(segment)))) {
    corrupt(`${label} 路径段非法 ${JSON.stringify(name)}`);
  }
  return part;
}

function* parseXml(xml, label) {
  xml = xml.replace(/\r\n?/g, '\n');
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(xml)) corrupt(`${label} 含 XML 1.0 非法字符`);
  const stack = [];
  const scopeStack = [];
  const namespaces = new Map([['xml', 'http://www.w3.org/XML/1998/namespace']]);
  let rootSeen = false;
  let eventCount = 0;
  let attributeCount = 0;
  const emit = event => {
    if (++eventCount > MAX_XML_EVENTS) corrupt(`${label} XML 事件数超过 ${MAX_XML_EVENTS}`);
    return event;
  };
  let pos = 0;
  while (pos < xml.length) {
    if (xml[pos] !== '<') {
      const next = xml.indexOf('<', pos);
      const end = next < 0 ? xml.length : next;
      const text = decodeXmlEntities(xml.slice(pos, end));
      if (text.includes(']]>')) corrupt(`${label} 文本含非法 ]]>`);
      if (stack.length === 0 && /[^ \t\n\r]/.test(text)) corrupt(`${label} 根元素外有文本`);
      if (text) yield emit({ type: 'text', value: text });
      pos = end;
      continue;
    }
    if (xml.startsWith('<!--', pos)) {
      const end = xml.indexOf('-->', pos + 4);
      if (end < 0) corrupt(`${label} 注释未闭合`);
      const body = xml.slice(pos + 4, end);
      if (body.includes('--') || body.endsWith('-')) corrupt(`${label} 注释含非法 --`);
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', pos)) {
      const end = xml.indexOf(']]>', pos + 9);
      if (end < 0) corrupt(`${label} CDATA 未闭合`);
      if (stack.length === 0) corrupt(`${label} 根元素外有 CDATA`);
      yield emit({ type: 'text', value: xml.slice(pos + 9, end) });
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<?', pos)) {
      const end = xml.indexOf('?>', pos + 2);
      if (end < 0) corrupt(`${label} 处理指令未闭合`);
      const body = xml.slice(pos + 2, end);
      if (/^xml(?:[ \t\n\r]|$)/.test(body)) {
        if (pos !== 0 || !/^xml[ \t\n\r]+version[ \t\n\r]*=[ \t\n\r]*(["'])1\.[01]\1(?:[ \t\n\r]+encoding[ \t\n\r]*=[ \t\n\r]*(["'])[Uu][Tt][Ff]-8\2)?(?:[ \t\n\r]+standalone[ \t\n\r]*=[ \t\n\r]*(["'])(?:yes|no)\3)?[ \t\n\r]*$/.test(body)) corrupt(`${label} XML 声明非法或编码不受支持`);
      } else {
        const target = /^([^ \t\n\r]+)(?:[ \t\n\r][\s\S]*)?$/.exec(body)?.[1];
        if (!target || !validName(target) || target.toLowerCase() === 'xml') corrupt(`${label} 处理指令目标非法`);
      }
      pos = end + 2;
      continue;
    }
    if (xml.startsWith('</', pos)) {
      const match = /^<\/([^ \t\n\r/>]+)[ \t\n\r]*>/.exec(xml.slice(pos));
      if (!match || !validQName(match[1])) corrupt(`${label} 结束标签非法@${pos}`);
      if (stack.at(-1) !== match[1]) corrupt(`${label} 标签错配:期望 </${stack.at(-1)}>,实为 </${match[1]}>`);
      const prefix = match[1].includes(':') ? match[1].slice(0, match[1].indexOf(':')) : '';
      const namespace = namespaces.get(prefix) ?? '';
      stack.pop();
      const previous = scopeStack.pop();
      for (const [key, value] of previous) {
        if (value === undefined) namespaces.delete(key);
        else namespaces.set(key, value);
      }
      yield emit({ type: 'end', name: match[1], namespace });
      pos += match[0].length;
      continue;
    }
    if (xml.startsWith('<!', pos)) corrupt(`${label} 含未支持声明@${pos}`);
    let quote = null;
    let end = pos + 1;
    for (; end < xml.length; end++) {
      const ch = xml[end];
      if (quote) { if (ch === quote) quote = null; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    if (end >= xml.length || quote) corrupt(`${label} 起始标签未闭合@${pos}`);
    const tag = xml.slice(pos + 1, end);
    const match = /^([^ \t\n\r/]+)([\s\S]*)$/.exec(tag);
    if (!match || !validQName(match[1])) corrupt(`${label} 起始标签非法@${pos}`);
    const name = match[1];
    let rest = match[2];
    const selfClosing = /\/$/.test(rest);
    if (selfClosing) rest = rest.slice(0, -1);
    const attrs = {};
    let ap = 0;
    while (ap < rest.length) {
      const separatorStart = ap;
      while (ap < rest.length && isXmlSpace(rest[ap])) ap++;
      if (ap === separatorStart) corrupt(`${label} <${name}> 属性间缺少空白@${pos + ap}`);
      if (ap === rest.length) break;
      const am = /^([^ \t\n\r=]+)[ \t\n\r]*=[ \t\n\r]*(["'])([\s\S]*?)\2/.exec(rest.slice(ap));
      if (!am || !validQName(am[1])) corrupt(`${label} <${name}> 属性非法@${pos + ap}`);
      if (Object.hasOwn(attrs, am[1])) corrupt(`${label} <${name}> 属性 ${am[1]} 重复`);
      if (++attributeCount > MAX_XML_ATTRIBUTES) corrupt(`${label} 属性数超过 ${MAX_XML_ATTRIBUTES}`);
      if (am[3].includes('<')) corrupt(`${label} <${name}> 属性含非法 <`);
      attrs[am[1]] = decodeXmlEntities(am[3].replace(/[\t\n\r]/g, ' '));
      ap += am[0].length;
    }
    const declarations = Object.entries(attrs).filter(([key]) => key === 'xmlns' || key.startsWith('xmlns:'));
    const previous = [];
    for (const [key, value] of declarations) {
      const prefix = key === 'xmlns' ? '' : key.slice(6);
      if ((prefix && !value) || prefix === 'xmlns' || value === 'http://www.w3.org/2000/xmlns/' || (prefix === 'xml' && value !== 'http://www.w3.org/XML/1998/namespace')) corrupt(`${label} 命名空间声明 ${key} 非法`);
      previous.push([prefix, namespaces.get(prefix)]);
      namespaces.set(prefix, value);
    }
    const colon = name.indexOf(':');
    const prefix = colon < 0 ? '' : name.slice(0, colon);
    if (prefix && !namespaces.get(prefix)) corrupt(`${label} 元素前缀 ${prefix} 未声明或为空`);
    const namespace = namespaces.get(prefix) ?? '';
    if (stack.length >= MAX_XML_DEPTH) corrupt(`${label} XML 深度超过 ${MAX_XML_DEPTH}`);
    const attributeNamespaces = {};
    const expandedAttributes = new Set();
    for (const key of Object.keys(attrs)) {
      if (key === 'xmlns' || key.startsWith('xmlns:')) continue;
      const attrColon = key.indexOf(':');
      const attrPrefix = attrColon < 0 ? '' : key.slice(0, attrColon);
      if (attrPrefix && !namespaces.get(attrPrefix)) corrupt(`${label} 属性前缀 ${attrPrefix} 未声明或为空`);
      const attrNamespace = attrPrefix ? (namespaces.get(attrPrefix) ?? '') : '';
      const expanded = `${attrNamespace}\u0000${localName(key)}`;
      if (expandedAttributes.has(expanded)) corrupt(`${label} 属性 ${key} 与同命名空间属性重复`);
      expandedAttributes.add(expanded);
      attributeNamespaces[key] = attrNamespace;
    }
    if (stack.length === 0) {
      if (rootSeen) corrupt(`${label} 含多个根元素`);
      rootSeen = true;
    }
    if (!selfClosing) { stack.push(name); scopeStack.push(previous); }
    const startEvent = { type: 'start', name, attrs, attributeNamespaces, namespace };
    for (const [property, attributeName] of [['ignorableNamespaces', 'Ignorable'], ['processContentNamespaces', 'ProcessContent'], ['requiresNamespaces', 'Requires']]) {
      const expectedNamespace = attributeName === 'Ignorable' ? NS_MARKUP_COMPATIBILITY : '';
      const key = Object.keys(attrs).find(k => localName(k) === attributeName && attributeNamespaces[k] === expectedNamespace);
      if (key !== undefined) startEvent[property] = markupNamespaces(attrs[key], namespaces, label, attributeName);
    }
    yield emit(startEvent);
    if (selfClosing) {
      yield emit({ type: 'end', name, namespace });
      for (const [key, value] of previous) {
        if (value === undefined) namespaces.delete(key);
        else namespaces.set(key, value);
      }
    }
    pos = end + 1;
  }
  if (stack.length) corrupt(`${label} 标签未闭合:${stack.join('/')}`);
  if (!rootSeen) corrupt(`${label} 无根元素`);
}

function unionNamespaces(left, right) {
  if (!right?.size) return left;
  const merged = new Set(left);
  for (const namespace of right) merged.add(namespace);
  return merged;
}
function isUnsupportedIgnorable(namespace, ignorable, processed) {
  return ignorable.has(namespace) && !SUPPORTED_NAMESPACES.has(namespace) && !processed.has(namespace);
}
function visibleAttributes(event, ignorable, processed) {
  let changed = false;
  for (const [key, namespace] of Object.entries(event.attributeNamespaces)) {
    if (namespace && isUnsupportedIgnorable(namespace, ignorable, processed)) { changed = true; break; }
  }
  if (!changed) return event;
  const attrs = {};
  const attributeNamespaces = {};
  for (const [key, value] of Object.entries(event.attrs)) {
    const namespace = event.attributeNamespaces[key];
    if (namespace && isUnsupportedIgnorable(namespace, ignorable, processed)) continue;
    attrs[key] = value;
    attributeNamespaces[key] = namespace;
  }
  return { ...event, attrs, attributeNamespaces };
}
function* markupCompatible(events) {
  const alternates = [];
  const scopes = [];
  const emptyNamespaces = new Set();
  let suppressed = 0;
  let depth = 0;
  for (const event of events) {
    const parentDepth = depth;
    if (event.type === 'start') depth++;
    else if (event.type === 'end') depth--;
    if (suppressed > 0) {
      if (event.type === 'start') suppressed++;
      else if (event.type === 'end') suppressed--;
      continue;
    }
    const mc = event.namespace === NS_MARKUP_COMPATIBILITY;
    const name = localName(event.name ?? '');
    if (event.type === 'end') {
      const scope = scopes.pop();
      if (!scope) corrupt('MCE 元素作用域错配');
      if (mc && name === 'AlternateContent') {
        const top = alternates.at(-1);
        if (!top || top.depth !== parentDepth) corrupt('AlternateContent 标签错配');
        alternates.pop();
        if (top.branch === null) corrupt('AlternateContent 无可证可见分支');
        continue;
      }
      if (mc && (name === 'Choice' || name === 'Fallback')) {
        const top = alternates.at(-1);
        if (!top || parentDepth !== top.depth + 1) corrupt('AlternateContent 分支标签错配');
        continue;
      }
      yield event;
      continue;
    }
    if (event.type === 'text') {
      const top = alternates.at(-1);
      if (top && parentDepth === top.depth && event.value.trim()) corrupt('AlternateContent 含分支外文本');
      yield event;
      continue;
    }
    if (event.type !== 'start') { yield event; continue; }
    const parentScope = scopes.at(-1) ?? { ignorable: emptyNamespaces, process: emptyNamespaces };
    const ignorable = unionNamespaces(parentScope.ignorable, event.ignorableNamespaces);
    const processed = unionNamespaces(parentScope.process, event.processContentNamespaces);
    const scope = { ignorable, process: processed };
    const isAlternate = mc && name === 'AlternateContent';
    const isBranch = mc && (name === 'Choice' || name === 'Fallback');
    if (!isBranch && (event.processContentNamespaces !== undefined || event.requiresNamespaces !== undefined)) corrupt('ProcessContent/Requires 只能用于 AlternateContent 分支');
    if (isAlternate) {
      scopes.push(scope);
      alternates.push({ depth, branch: null, choices: 0, fallback: false });
      continue;
    }
    if (isBranch) {
      const top = alternates.at(-1);
      if (!top || parentDepth !== top.depth) corrupt('AlternateContent 分支必须是其直接子元素');
      if (name === 'Choice') {
        if (top.fallback) corrupt('AlternateContent 的 Choice 不能位于 Fallback 之后');
        top.choices++;
      } else {
        if (top.fallback || top.choices === 0 || event.requiresNamespaces?.size) corrupt('AlternateContent 的 Fallback 顺序、次数或属性非法');
        top.fallback = true;
      }
      const requires = event.requiresNamespaces ?? emptyNamespaces;
      const unsupported = name === 'Choice' && [...requires].some(namespace =>
        ignorable.has(namespace) && !SUPPORTED_NAMESPACES.has(namespace));
      if (top.branch === null && name === 'Choice' && [...requires].some(namespace => !SUPPORTED_NAMESPACES.has(namespace) && !ignorable.has(namespace))) {
        corrupt('AlternateContent Choice Requires 含无法证明支持的命名空间');
      }
      if (top.branch !== null || unsupported) {
        suppressed = 1;
        continue;
      }
      scopes.push(scope);
      top.branch = name.toLowerCase();
      continue;
    }
    const top = alternates.at(-1);
    if (top && parentDepth === top.depth) corrupt('AlternateContent 含非法直接子元素');
    if (isUnsupportedIgnorable(event.namespace, ignorable, processed)) {
      if (parentDepth === 0) corrupt('mc:Ignorable 不得抑制真实 XML 根元素');
      suppressed = 1;
      continue;
    }
    scopes.push(scope);
    yield visibleAttributes(event, ignorable, processed);
  }
  if (suppressed !== 0 || scopes.length !== 0 || alternates.length !== 0) corrupt('MCE 标签或作用域未闭合');
}

function* officeXml(xml, label, rootNamespaces, rootName) {
  let rootSeen = false;
  function* rooted() {
    for (const event of parseXml(xml, label)) {
      if (event.type === 'start' && !rootSeen) {
        if (!rootNamespaces.includes(event.namespace)) corrupt(`${label} 根命名空间不符:${event.namespace || '(none)'}`);
        if (localName(event.name) !== rootName) corrupt(`${label} 根元素不符:期望 ${rootName},得 ${event.name}`);
        rootSeen = true;
      }
      yield event;
    }
  }
  yield* markupCompatible(rooted());
}

function unzip(buffer, limits) {
  if (buffer.length < 22) corrupt('长度不足');
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (u32(buffer, i, 'EOCD') !== 0x06054b50) continue;
    const comment = u16(buffer, i + 20, 'EOCD comment');
    if (i + 22 + comment === buffer.length) { end = i; break; }
  }
  if (end < 0) corrupt('EOCD 缺席或注释长度不符');
  if (u16(buffer, end + 4, 'EOCD disk') !== 0 || u16(buffer, end + 6, 'EOCD cd disk') !== 0) corrupt('跨磁盘包不支持');
  const diskEntries = u16(buffer, end + 8, 'EOCD disk entries');
  const totalEntries = u16(buffer, end + 10, 'EOCD entries');
  if (diskEntries !== totalEntries || totalEntries === 0xffff) corrupt('ZIP64 或磁盘条目数不一致');
  if (totalEntries > MAX_ENTRIES) corrupt(`条目数 ${totalEntries}>${MAX_ENTRIES}`);
  const centralSize = u32(buffer, end + 12, 'EOCD central size');
  const centralOffset = u32(buffer, end + 16, 'EOCD central offset');
  if (centralSize === 0xffffffff || centralOffset === 0xffffffff) corrupt('ZIP64 不支持');
  need(buffer, centralOffset, centralSize, 'central directory');
  if (centralOffset + centralSize > end) corrupt('中央目录越过 EOCD');
  const entries = new Map();
  let pos = centralOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (u32(buffer, pos, 'central header') !== 0x02014b50) corrupt(`中央目录第 ${i} 项签名错误`);
    const flags = u16(buffer, pos + 8, 'central flags');
    const method = u16(buffer, pos + 10, 'central method');
    const crc = u32(buffer, pos + 16, 'central crc');
    const compressedSize = u32(buffer, pos + 20, 'central compressed size');
    const size = u32(buffer, pos + 24, 'central size');
    const nameLength = u16(buffer, pos + 28, 'central name length');
    const extraLength = u16(buffer, pos + 30, 'central extra length');
    const commentLength = u16(buffer, pos + 32, 'central comment length');
    const disk = u16(buffer, pos + 34, 'central disk');
    const localOffset = u32(buffer, pos + 42, 'central local offset');
    need(buffer, pos + 46, nameLength + extraLength + commentLength, 'central variable fields');
    if (disk !== 0) corrupt('跨磁盘条目不支持');
    if (flags & 1) corrupt('加密 ZIP 条目不支持');
    if (method !== 0 && method !== 8) corrupt(`压缩方法 ${method} 不支持`);
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) corrupt('ZIP64 条目不支持');
    let name;
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(pos + 46, pos + 46 + nameLength)); }
    catch { corrupt('条目名不是合法 UTF-8'); }
    const directory = name.endsWith('/');
    const partName = validatePartName(directory ? name.slice(0, -1) : name, 'ZIP 条目名');
    const identity = canonicalPartName(partName);
    if (!directory && entries.has(identity)) corrupt(`条目名重复或大小写歧义 ${JSON.stringify(name)}`);
    if (u32(buffer, localOffset, 'local header') !== 0x04034b50) corrupt(`${name} 本地头签名错误`);
    if (u16(buffer, localOffset + 6, 'local flags') !== flags || u16(buffer, localOffset + 8, 'local method') !== method) corrupt(`${name} 本地/中央头不一致`);
    const localNameLength = u16(buffer, localOffset + 26, 'local name length');
    const localExtraLength = u16(buffer, localOffset + 28, 'local extra length');
    need(buffer, localOffset + 30, localNameLength + localExtraLength, 'local variable fields');
    if (!buffer.subarray(localOffset + 30, localOffset + 30 + localNameLength).equals(buffer.subarray(pos + 46, pos + 46 + nameLength))) corrupt(`${name} 本地/中央条目名不一致`);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    need(buffer, dataOffset, compressedSize, `${name} compressed data`);
    if (dataOffset + compressedSize > centralOffset) corrupt(`${name} 数据区越过中央目录`);
    if (!directory) entries.set(identity, { name, method, crc, size, compressedSize, dataOffset });
    pos += 46 + nameLength + extraLength + commentLength;
  }
  if (pos !== centralOffset + centralSize) corrupt('中央目录长度不符');
  function readEntry(entry) {
    if (entry.size > limits.maxEntryBytes) corrupt(`${entry.name} 解压尺寸 ${entry.size}>${limits.maxEntryBytes}`);
    const compressed = buffer.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);
    let plain;
    try { plain = entry.method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: limits.maxEntryBytes + 1 }); }
    catch (e) { corrupt(`${entry.name} 解压失败:${e.message}`); }
    if (plain.length !== entry.size) corrupt(`${entry.name} 解压尺寸不符(期望 ${entry.size},实得 ${plain.length})`);
    if (crc32(plain) !== entry.crc) corrupt(`${entry.name} CRC32 不符`);
    return plain;
  }
  return { entries, readEntry };
}

function attribute(attrs, name) {
  return Object.hasOwn(attrs, name) ? attrs[name] : undefined;
}
function relationshipId(event) {
  const key = Object.keys(event.attrs).find(k => localName(k) === 'id' && OFFICE_RELATIONSHIP_NAMESPACES.includes(event.attributeNamespaces[k]));
  return key === undefined ? undefined : event.attrs[key];
}
function entryOf(archive, name) {
  return archive.entries.get(canonicalPartName(name));
}
function relationships(archive, state, relsPath) {
  const xml = decodeUtf8(readSelected(archive, state, relsPath, 'relationships'), relsPath);
  const map = new Map();
  let depth = 0;
  for (const event of officeXml(xml, relsPath, [NS_RELATIONSHIPS], 'Relationships')) {
    if (event.type === 'end') { depth--; continue; }
    if (event.type !== 'start') continue;
    depth++;
    if (depth !== 2 || event.namespace !== NS_RELATIONSHIPS || localName(event.name) !== 'Relationship') continue;
    const id = attribute(event.attrs, 'Id');
    const target = attribute(event.attrs, 'Target');
    const type = attribute(event.attrs, 'Type');
    const targetMode = attribute(event.attrs, 'TargetMode');
    if (!id || !target || !type || map.has(id)) corrupt(`${relsPath} Relationship Id/Target/Type 缺失或重复`);
    if (targetMode !== undefined && targetMode !== 'Internal' && targetMode !== 'External') corrupt(`${relsPath} TargetMode 非法`);
    map.set(id, { target, type, targetMode });
  }
  return map;
}
function resolveRelationship(ownerDir, relationship, label) {
  const target = relationship.target;
  if (relationship.targetMode === 'External') corrupt(`${label} 指向外部关系`);
  const relative = validatePartName(target, `${label} Target`, { absolute: true, dotSegments: true });
  const resolved = canonicalPartName(path.posix.normalize(path.posix.join(target.startsWith('/') ? '' : ownerDir, relative)));
  if (resolved === '..' || resolved.startsWith('../')) corrupt(`${label} Target 越出包根`);
  return resolved;
}
function relationshipPartPath(part) {
  return path.posix.join(path.posix.dirname(part), '_rels', `${path.posix.basename(part)}.rels`);
}
function contentTypes(archive, state) {
  if (!entryOf(archive, '[Content_Types].xml')) corrupt('[Content_Types].xml 缺席');
  const xml = decodeUtf8(readSelected(archive, state, '[Content_Types].xml', 'content-types'), '[Content_Types].xml');
  const overrides = new Map();
  const defaults = new Map();
  let depth = 0;
  for (const event of officeXml(xml, '[Content_Types].xml', [NS_CONTENT_TYPES], 'Types')) {
    if (event.type === 'end') { depth--; continue; }
    if (event.type === 'text') {
      if (event.value.trim()) corrupt('[Content_Types].xml 含非空白文本');
      continue;
    }
    if (event.type !== 'start') continue;
    depth++;
    if (depth === 1) continue;
    if (depth !== 2 || event.namespace !== NS_CONTENT_TYPES) corrupt('[Content_Types].xml 含非法子元素');
    const name = localName(event.name);
    if (name === 'Default') {
      const extension = attribute(event.attrs, 'Extension');
      const contentType = attribute(event.attrs, 'ContentType');
      if (!extension || !/^[A-Za-z0-9]+$/.test(extension) || !contentType?.trim()) corrupt('[Content_Types].xml Default 属性非法');
      const key = extension.toLowerCase();
      if (defaults.has(key)) corrupt(`[Content_Types].xml Default 扩展重复 ${extension}`);
      defaults.set(key, contentType);
    } else if (name === 'Override') {
      const partName = attribute(event.attrs, 'PartName');
      const contentType = attribute(event.attrs, 'ContentType');
      if (!partName?.startsWith('/') || !contentType?.trim()) corrupt('[Content_Types].xml Override 属性非法');
      const part = canonicalPartName(validatePartName(partName, '[Content_Types].xml PartName', { absolute: true }));
      if (overrides.has(part)) corrupt(`[Content_Types].xml Override 部件重复 ${partName}`);
      if (!entryOf(archive, part)) corrupt(`[Content_Types].xml Override 指向缺席部件 ${partName}`);
      overrides.set(part, contentType);
    } else corrupt(`[Content_Types].xml 未知直接子元素 ${event.name}`);
  }
  if (depth !== 0) corrupt('[Content_Types].xml 标签未闭合');
  return { overrides, defaults };
}
function partContentType(types, part) {
  const identity = canonicalPartName(part);
  const base = path.posix.basename(identity);
  const extension = (base.startsWith('.') ? base.slice(1) : path.posix.extname(base).slice(1)).toLowerCase();
  return types.overrides.get(identity) ?? types.defaults.get(extension);
}
function expectedContentType(role, extension) {
  if (role === 'content-types') return CONTENT_TYPES_CONTENT_TYPE;
  if (role === 'relationships') return RELATIONSHIPS_CONTENT_TYPE;
  if (role === 'main') return OFFICE_MAIN_CONTENT_TYPES[extension];
  if (role === 'worksheet') return WORKSHEET_CONTENT_TYPE;
  if (role === 'sharedStrings') return SHARED_STRINGS_CONTENT_TYPE;
  if (role === 'slide') return SLIDE_CONTENT_TYPE;
  corrupt(`未知 OPC 部件角色 ${role}`);
}
function workbookSheets(archive, state, workbookPath) {
  if (!entryOf(archive, workbookPath)) corrupt(`${workbookPath} 缺席`);
  const ownerDir = path.posix.dirname(workbookPath);
  const rels = relationships(archive, state, relationshipPartPath(workbookPath));
  const xml = decodeUtf8(readSelected(archive, state, workbookPath, 'main'), workbookPath);
  const sheets = [];
  const names = new Set();
  const elements = [];
  for (const event of officeXml(xml, workbookPath, SPREADSHEET_NAMESPACES, 'workbook')) {
    if (event.type === 'start') {
      if (elements.length === 2 && SPREADSHEET_NAMESPACES.includes(elements[1].namespace) && localName(elements[1].name) === 'sheets' &&
          SPREADSHEET_NAMESPACES.includes(event.namespace) && localName(event.name) === 'sheet') {
        const name = decodeXString(attribute(event.attrs, 'name'));
        const id = relationshipId(event);
        if (!name || !id || names.has(name)) corrupt('workbook sheet name/id 缺失或重名');
        names.add(name);
        const relationship = rels.get(id);
        if (!relationship) corrupt(`workbook sheet ${JSON.stringify(name)} 的关系 ${id} 缺席`);
        if (!SHEET_RELATIONSHIP_TYPES.has(relationship.type)) corrupt(`workbook sheet ${JSON.stringify(name)} 关系 Type 非法`);
        const part = resolveRelationship(ownerDir, relationship, `workbook sheet ${JSON.stringify(name)}`);
        sheets.push({ name, part: entryOf(archive, part) ? part : null, type: relationship.type });
      }
      elements.push(event);
    } else if (event.type === 'end') elements.pop();
  }
  const sharedMatches = [...rels.values()].filter(rel => SHARED_STRINGS_RELATIONSHIP_TYPES.has(rel.type));
  if (sharedMatches.length > 1) corrupt('workbook sharedStrings 关系数超过 1');
  let sharedPart = null;
  let sharedMissing = false;
  if (sharedMatches.length === 1) {
    sharedPart = resolveRelationship(ownerDir, sharedMatches[0], 'workbook sharedStrings');
    if (!entryOf(archive, sharedPart)) { sharedPart = null; sharedMissing = true; }
  }
  return { sheets, sharedPart, sharedMissing };
}
function presentationSlides(archive, state, presentationPath) {
  if (!entryOf(archive, presentationPath)) corrupt(`${presentationPath} 缺席`);
  const ownerDir = path.posix.dirname(presentationPath);
  const rels = relationships(archive, state, relationshipPartPath(presentationPath));
  const xml = decodeUtf8(readSelected(archive, state, presentationPath, 'main'), presentationPath);
  const slides = [];
  const elements = [];
  for (const event of officeXml(xml, presentationPath, PRESENTATION_NAMESPACES, 'presentation')) {
    if (event.type === 'start') {
      if (elements.length === 2 && PRESENTATION_NAMESPACES.includes(elements[1].namespace) && localName(elements[1].name) === 'sldIdLst' &&
          PRESENTATION_NAMESPACES.includes(event.namespace) && localName(event.name) === 'sldId') {
        const id = relationshipId(event);
        const relationship = rels.get(id);
        if (!relationship) corrupt(`presentation slide 关系 ${id} 缺席`);
        if (!SLIDE_RELATIONSHIP_TYPES.has(relationship.type)) corrupt('presentation slide 关系 Type 非法');
        const part = resolveRelationship(ownerDir, relationship, 'presentation slide');
        slides.push(entryOf(archive, part) ? part : null);
      }
      elements.push(event);
    } else if (event.type === 'end') elements.pop();
  }
  return slides;
}
function officeDocumentPart(archive, state) {
  const rels = relationships(archive, state, '_rels/.rels');
  const matches = [...rels.values()].filter(rel => OFFICE_DOCUMENT_RELATIONSHIP_TYPES.has(rel.type));
  if (matches.length !== 1) corrupt(`包根 officeDocument 关系数 ${matches.length}≠1`);
  const part = resolveRelationship('', matches[0], '包根 officeDocument');
  return entryOf(archive, part) ? part : null;
}
function contentParts(archive, mainPart, state, extension, sheets = []) {
  if (extension === '.docx') return { parts: [mainPart], incomplete: false };
  if (extension === '.pptx') {
    const slides = presentationSlides(archive, state, mainPart);
    return {
      parts: [...new Set(slides.filter(part => part !== null))],
      incomplete: slides.some(part => part === null),
    };
  }
  return {
    parts: [...new Set(sheets.filter(sheet => sheet.part !== null && WORKSHEET_RELATIONSHIP_TYPES.has(sheet.type)).map(sheet => sheet.part))],
    incomplete: sheets.some(sheet => sheet.part === null),
  };
}
class OfficePartAbsent extends Error {}
function paragraphText(xml, label, rootNamespace, textNamespace, append) {
  let paragraph = null;
  const paragraphStack = [];
  let extensionDepth = 0;
  let textDepth = 0;
  const rootNamespaces = rootNamespace === NS_WORD ? WORD_NAMESPACES : PRESENTATION_NAMESPACES;
  const textNamespaces = rootNamespace === NS_WORD ? WORD_NAMESPACES : DRAWING_NAMESPACES;
  for (const event of officeXml(xml, label, rootNamespaces, rootNamespace === NS_WORD ? 'document' : 'sld')) {
    const name = localName(event.name ?? '');
    const extension = rootNamespace !== NS_WORD && name === 'extLst' &&
      (PRESENTATION_NAMESPACES.includes(event.namespace) || DRAWING_NAMESPACES.includes(event.namespace));
    if (event.type === 'start') {
      if (extension) extensionDepth++;
      if (extensionDepth === 0 && textNamespaces.includes(event.namespace) && name === 'p') {
        paragraphStack.push(true);
        if (paragraph === null) paragraph = [];
      } else if (extensionDepth > 0 && textNamespaces.includes(event.namespace) && name === 'p') {
        paragraphStack.push(false);
      }
      const visibleParagraph = extensionDepth === 0 && paragraphStack.at(-1) === true;
      if (visibleParagraph && textNamespaces.includes(event.namespace) && name === 't') textDepth++;
      if (visibleParagraph && textNamespaces.includes(event.namespace) && (name === 'tab' || name === 'br' || (rootNamespace === NS_WORD && name === 'cr'))) append(paragraph, name === 'tab' ? '\t' : '\n');
    } else if (event.type === 'end') {
      if (extension) extensionDepth--;
      if (name === 't' && textDepth > 0) textDepth--;
      if (textNamespaces.includes(event.namespace) && name === 'p' && paragraphStack.length > 0) {
        const visible = paragraphStack.pop();
        if (visible && paragraphStack.length === 0) {
          append(null, paragraph.join('') + '\n');
          paragraph = null;
        }
      }
    } else if (event.type === 'text' && paragraph !== null && textDepth > 0 &&
        extensionDepth === 0 && paragraphStack.at(-1) === true) append(paragraph, event.value);
  }
}
function sharedStrings(xml, label, append) {
  let item = null;
  let text = null;
  let textDepth = 0;
  let phoneticDepth = 0;
  const elements = [];
  for (const event of officeXml(xml, label, SPREADSHEET_NAMESPACES, 'sst')) {
    const name = localName(event.name ?? '');
    const spreadsheet = SPREADSHEET_NAMESPACES.includes(event.namespace);
    const schemaItem = spreadsheet && name === 'si' &&
      ((event.type === 'start' && elements.length === 1) || (event.type === 'end' && elements.length === 2));
    const schemaPhonetic = item !== null && spreadsheet && name === 'rPh' &&
      ((event.type === 'start' && elements.length === 2) || (event.type === 'end' && elements.length === 3));
    const schemaText = item !== null && phoneticDepth === 0 && spreadsheet && name === 't' &&
      ((event.type === 'start' && elements.length === 2) ||
       (event.type === 'start' && elements.length === 3 && SPREADSHEET_NAMESPACES.includes(elements[1].namespace) && localName(elements[1].name) === 'si' && SPREADSHEET_NAMESPACES.includes(elements[2].namespace) && localName(elements[2].name) === 'r'));
    if (event.type === 'start') {
      if (text !== null) corrupt(`${label} 共享字符串文本含子元素`);
      if (schemaItem) {
        if (item !== null) corrupt(`${label} 共享字符串项嵌套`);
        item = [];
      } else if (schemaPhonetic) phoneticDepth++;
      else if (schemaText) { text = []; textDepth++; }
      elements.push(event);
    } else if (event.type === 'end') {
      if (spreadsheet && name === 't' && textDepth > 0) {
        item.push(decodeXString(text.join('')));
        text = null;
        textDepth--;
      }
      if (schemaPhonetic) phoneticDepth--;
      if (schemaItem && item !== null) { append(null, item.join('')); item = null; }
      elements.pop();
    } else if (event.type === 'text' && text !== null && phoneticDepth === 0) text.push(event.value);
  }
}
function worksheetText(xml, shared, label, append) {
  let cell = null;
  let value = '';
  let inValue = false;
  let inline = null;
  let inlineDepth = 0;
  let text = null;
  let textDepth = 0;
  let phoneticDepth = 0;
  const finishCell = () => {
    if (cell === null) return;
    let cellText = inline !== null ? inline.join('') : decodeXString(value);
    if (cell.type === 's') {
      if (shared === null) throw new OfficePartAbsent(`${label} 引用的 sharedStrings 部件缺席`);
      if (!/^\d+$/.test(cellText)) corrupt(`${label} 共享字符串索引非法 ${JSON.stringify(cellText)}`);
      const index = Number(cellText);
      if (index >= shared.length) corrupt(`${label} 共享字符串索引 ${index} 越界(共 ${shared.length})`);
      cellText = shared[index];
    }
    append(null, cellText + '\n');
    cell = null; value = ''; inValue = false; inline = null; inlineDepth = 0; text = null; textDepth = 0; phoneticDepth = 0;
  };
  const elements = [];
  for (const event of officeXml(xml, label, SPREADSHEET_NAMESPACES, 'worksheet')) {
    const name = localName(event.name ?? '');
    const spreadsheet = SPREADSHEET_NAMESPACES.includes(event.namespace);
    const schemaCell = spreadsheet && name === 'c' &&
      ((event.type === 'start' && elements.length === 3) || (event.type === 'end' && elements.length === 4)) &&
      SPREADSHEET_NAMESPACES.includes(elements[1].namespace) && localName(elements[1].name) === 'sheetData' &&
      SPREADSHEET_NAMESPACES.includes(elements[2].namespace) && localName(elements[2].name) === 'row';
    const directChildOfCell = cell !== null &&
      ((event.type === 'start' && elements.length === 4) || (event.type === 'end' && elements.length === 5)) &&
      SPREADSHEET_NAMESPACES.includes(elements[3].namespace) && localName(elements[3].name) === 'c';
    const schemaValue = directChildOfCell && spreadsheet && name === 'v';
    const schemaInline = directChildOfCell && spreadsheet && name === 'is' && inline !== null;
    const directChildOfInline = inlineDepth > 0 &&
      ((event.type === 'start' && elements.length === 5) || (event.type === 'end' && elements.length === 6)) &&
      SPREADSHEET_NAMESPACES.includes(elements[4].namespace) && localName(elements[4].name) === 'is';
    const schemaPhonetic = directChildOfInline && spreadsheet && name === 'rPh';
    const schemaText = inlineDepth > 0 && phoneticDepth === 0 && spreadsheet && name === 't' &&
      ((event.type === 'start' && elements.length === 5) ||
       (event.type === 'start' && elements.length === 6 && SPREADSHEET_NAMESPACES.includes(elements[4].namespace) && localName(elements[4].name) === 'is' && SPREADSHEET_NAMESPACES.includes(elements[5].namespace) && localName(elements[5].name) === 'r'));
    if (event.type === 'start') {
      if (inValue || text !== null) corrupt(`${label} 单元格简单文本含子元素`);
      if (schemaCell) {
        if (cell !== null) corrupt(`${label} 单元格嵌套`);
        cell = { type: attribute(event.attrs, 't') }; value = ''; inline = cell.type === 'inlineStr' ? [] : null;
      } else if (schemaValue) { value = ''; inValue = true; }
      else if (schemaInline) inlineDepth++;
      else if (schemaPhonetic) phoneticDepth++;
      else if (schemaText) { text = []; textDepth++; }
      elements.push(event);
    } else if (event.type === 'end') {
      if (schemaCell && cell) finishCell();
      else if (schemaValue) inValue = false;
      else if (schemaInline) inlineDepth--;
      else if (schemaPhonetic) phoneticDepth--;
      else if (spreadsheet && name === 't' && textDepth > 0) {
        inline.push(decodeXString(text.join('')));
        text = null;
        textDepth--;
      }
      elements.pop();
    } else if (event.type === 'text' && cell) {
      if (inValue) value += event.value;
      else if (text !== null && phoneticDepth === 0) text.push(event.value);
    }
  }
  if (cell !== null) corrupt(`${label} 单元格未闭合`);
}

function readSelected(archive, state, name, role) {
  const identity = canonicalPartName(name);
  if (state.cache.has(identity)) return state.cache.get(identity);
  const entry = entryOf(archive, identity);
  if (!entry) corrupt(`选中部件 ${name} 缺席`);
  const expected = expectedContentType(role, state.extension);
  const actual = role === 'content-types' ? expected : partContentType(state.contentTypes, identity);
  if (actual !== expected) corrupt(`${name} ContentType 与 ${role} 角色不符:${actual ?? '(缺席)'}`);
  const plain = archive.readEntry(entry);
  state.bytes += plain.length;
  if (state.bytes > MAX_SELECTED_BYTES) corrupt(`选中 XML 总尺寸超过 ${MAX_SELECTED_BYTES}B`);
  state.cache.set(identity, plain);
  return plain;
}

function limitOf(value, fallback, hardMax) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
export async function extractOfficeText(check, world) {
  const extension = path.extname(check.path).toLowerCase();
  if (!OFFICE_EXTENSIONS.has(extension)) throw new Error(`Office 核查仅支持 .xlsx/.docx/.pptx,得 ${extension || '(无扩展名)'}`);
  const st = await world.stat(check.path);
  if (!st.exists) return { exists: false, text: '', parts: [], evidence: st.raw };
  if (!st.isFile) return { exists: false, text: '', parts: [], evidence: st.raw };
  const maxArchiveBytes = Math.min(HARD_MAX_ARCHIVE, limitOf(check.maxArchiveBytes, 32 * 1024 * 1024, HARD_MAX_ARCHIVE));
  const maxEntryBytes = HARD_MAX_ENTRY;
  const maxTextChars = Math.min(HARD_MAX_TEXT, limitOf(check.maxTextChars, 8 * 1024 * 1024, HARD_MAX_TEXT));
  if (maxArchiveBytes <= 0 || maxTextChars <= 0) throw new Error('Office 核查容量上限必须为正数');
  const file = await world.readFile(check.path, maxArchiveBytes);
  if (!Buffer.isBuffer(file.data)) throw new Error('Office 核查 readFile 通道未返回 Buffer');
  if (file.data.length > maxArchiveBytes) throw new Error(`Office 包尺寸 ${file.data.length}>${maxArchiveBytes}`);
  const archive = unzip(file.data, { maxEntryBytes });
  const { entries } = archive;
  const evidence = [st.raw, file.raw, `ZIP entries=${entries.size} bytes=${file.data.length}`];
  const state = { cache: new Map(), bytes: 0, contentTypes: null, extension };
  state.contentTypes = contentTypes(archive, state);
  const mainPart = officeDocumentPart(archive, state);
  if (mainPart !== null && partContentType(state.contentTypes, mainPart) !== OFFICE_MAIN_CONTENT_TYPES[extension]) corrupt(`officeDocument 主部件 ContentType 与 ${extension} 不符`);
  const workbook = extension === '.xlsx' && mainPart !== null ? workbookSheets(archive, state, mainPart) : { sheets: [], sharedPart: null, sharedMissing: false };
  const sheets = workbook.sheets;
  const selection = mainPart === null
    ? { parts: [], incomplete: true }
    : contentParts(archive, mainPart, state, extension, sheets);
  const available = selection.parts;
  let parts;
  if (check.entry !== undefined) {
    const selectedEntry = canonicalPartName(check.entry);
    parts = available.some(part => canonicalPartName(part) === selectedEntry) ? [selectedEntry] : [];
  } else if (check.sheet !== undefined) {
    if (extension !== '.xlsx') throw new Error('sheet 选择器仅用于 .xlsx');
    const selected = sheets.find(sheet => sheet.name === check.sheet);
    parts = selected && available.includes(selected.part) ? [selected.part] : [];
  } else parts = selection.incomplete ? [] : available;
  if (parts.length > MAX_SELECTED_PARTS) corrupt(`选中部件数 ${parts.length}>${MAX_SELECTED_PARTS}`);
  const chunks = [];
  let totalChars = 0;
  const append = (target, text) => {
    if (!text) return;
    if (totalChars + text.length > maxTextChars) throw new Error(`Office 文本量超过上限 ${maxTextChars}`);
    totalChars += text.length;
    (target ?? chunks).push(text);
  };
  const shared = workbook.sharedPart === null ? null : [];
  if (extension === '.xlsx' && parts.length > 0 && workbook.sharedPart !== null) {
    const sharedPath = workbook.sharedPart;
    const plain = readSelected(archive, state, sharedPath, 'sharedStrings');
    sharedStrings(decodeUtf8(plain, sharedPath), sharedPath, (target, text) => {
      if (target === null) {
        if (shared.length >= MAX_SHARED_STRINGS) corrupt(`共享字符串数超过 ${MAX_SHARED_STRINGS}`);
        shared.push(text);
      }
    });
  }
  try {
    for (const part of parts) {
      const plain = readSelected(archive, state, part, extension === '.xlsx' ? 'worksheet' : extension === '.pptx' ? 'slide' : 'main');
      evidence.push(`${part}:${plain.length}B`);
      const xml = decodeUtf8(plain, part);
      if (extension === '.xlsx') worksheetText(xml, shared, part, append);
      else if (extension === '.docx') paragraphText(xml, part, NS_WORD, NS_WORD, append);
      else paragraphText(xml, part, NS_PRESENTATION, NS_DRAWING, append);
    }
  } catch (e) {
    if (!(e instanceof OfficePartAbsent)) throw e;
    chunks.length = 0;
    parts = [];
    evidence.push(`absent=${e.message}`);
  }
  const text = chunks.join('');
  evidence.push(`selected=${parts.join(',') || '(none)'}`, `selectedBytes=${state.bytes}`, `text=${JSON.stringify(text.slice(0, 2000))}`);
  return { exists: true, text, parts, evidence: evidence.join('\n') };
}
