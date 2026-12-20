import { open, stat } from 'node:fs/promises';
import { extractOdpWorkedExampleTemplate } from './odpWorkedExample.js';
import { canonicalPart, parseArchive, readEntry } from './officePackage.js';
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_SELECTED_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_CHARS = 8 * 1024 * 1024;
const MAX_SHARED_STRINGS = 65536;
function fail(message) {
    throw new Error(message);
}
function errorCode(error) {
    return error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : '';
}
function absent(error) {
    return errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR';
}
async function readArchiveFile(path) {
    let before;
    try {
        before = await stat(path);
    }
    catch (error) {
        if (absent(error))
            return undefined;
        throw error;
    }
    if (!before.isFile())
        return undefined;
    if (before.size > MAX_ARCHIVE_BYTES)
        fail('Office archive exceeds 16 MiB limit');
    let handle;
    try {
        handle = await open(path, 'r');
    }
    catch (error) {
        if (absent(error))
            return undefined;
        throw error;
    }
    try {
        const info = await handle.stat();
        if (!info.isFile())
            return undefined;
        if (info.size > MAX_ARCHIVE_BYTES)
            fail('Office archive exceeds 16 MiB limit');
        const buffer = Buffer.allocUnsafe(MAX_ARCHIVE_BYTES + 1);
        let length = 0;
        while (length <= MAX_ARCHIVE_BYTES) {
            const { bytesRead } = await handle.read(buffer, length, MAX_ARCHIVE_BYTES + 1 - length, null);
            if (bytesRead === 0)
                break;
            length += bytesRead;
        }
        if (length > MAX_ARCHIVE_BYTES)
            fail('Office archive exceeds 16 MiB limit');
        return buffer.subarray(0, length);
    }
    finally {
        await handle.close();
    }
}
function validateXml(xml) {
    if (xml.length > MAX_ENTRY_BYTES || /<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(xml))
        fail('unsupported or oversized Office XML');
}
function decodeEntities(text) {
    if (/&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);)/.test(text))
        fail('unknown XML entity');
    return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (whole, entity) => {
        if (entity === 'amp')
            return '&';
        if (entity === 'lt')
            return '<';
        if (entity === 'gt')
            return '>';
        if (entity === 'quot')
            return '"';
        if (entity === 'apos')
            return "'";
        const hex = entity.startsWith('#x');
        const value = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
        if (!Number.isFinite(value) || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff))
            fail('invalid XML character reference');
        return String.fromCodePoint(value);
    });
}
function xmlText(xml) {
    validateXml(xml);
    const tags = /<!--[\s\S]*?-->|<[^>]*>/g;
    let captureStart = -1;
    let output = '';
    let tokens = 0;
    for (let match = tags.exec(xml); match; match = tags.exec(xml)) {
        if (++tokens > 200000 || output.length > MAX_TEXT_CHARS)
            fail('Office XML token or text limit exceeded');
        const tag = match[0];
        if (tag.startsWith('<!--'))
            continue;
        const parsed = /^<\s*(\/?)\s*(?:[A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)/.exec(tag);
        if (!parsed)
            fail('invalid Office XML tag');
        const closing = parsed[1] === '/';
        const local = parsed[2].toLowerCase();
        if (local === 't') {
            if (closing) {
                if (captureStart < 0)
                    fail('unmatched Office XML text close');
                const raw = xml.slice(captureStart, match.index).replace(/<[^>]*>/g, '');
                output += decodeEntities(raw);
                captureStart = -1;
            }
            else {
                if (captureStart >= 0)
                    fail('nested Office XML text nodes');
                captureStart = tags.lastIndex;
            }
        }
        else if (closing && (local === 'p' || local === 'row'))
            output += '\n';
    }
    if (captureStart >= 0)
        fail('unclosed Office XML text node');
    return output;
}
function attribute(attrs, name) {
    const match = new RegExp(`(?:^|\\s)(?:[A-Za-z_][\\w.-]*:)?${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i').exec(attrs);
    return match ? decodeEntities(match[2]) : undefined;
}
function resolveTarget(basePart, target) {
    if (!target || target.length > 1024 || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(target) || target.startsWith('//') || /[?#]/.test(target) || target.includes('\\')) {
        fail('Office relationship target is external or invalid');
    }
    let decoded;
    try {
        decoded = decodeURIComponent(target);
    }
    catch {
        fail('Office relationship target has invalid escaping');
    }
    if (decoded.startsWith('/'))
        return canonicalPart(decoded.slice(1));
    const parts = basePart.split('/').slice(0, -1);
    for (const part of decoded.split('/')) {
        if (part === '' || part === '.')
            continue;
        if (part === '..') {
            if (parts.length === 0)
                fail('Office relationship escapes the package root');
            parts.pop();
        }
        else
            parts.push(part);
    }
    return canonicalPart(parts.join('/'));
}
function markupSource(xml) {
    const source = xml.replace(/<!--[\s\S]*?-->/g, '');
    if (source.includes('<!--'))
        fail('unterminated Office XML comment');
    return source;
}
function relationships(xml) {
    const values = [];
    const ids = new Set();
    for (const match of markupSource(xml).matchAll(/<(?:[A-Za-z_][\w.-]*:)?Relationship\b([^>]*)>/g)) {
        const id = attribute(match[1], 'Id');
        const target = attribute(match[1], 'Target');
        const type = attribute(match[1], 'Type');
        if (!id || !target || !type)
            fail('Office relationship is missing Id, Target, or Type');
        if (ids.has(id))
            fail('Office relationship contains a duplicate Id');
        ids.add(id);
        values.push({ id, target, type, external: attribute(match[1], 'TargetMode')?.toLowerCase() === 'external' });
    }
    return values;
}
function relationshipType(relation, suffix) {
    return relation.type.toLowerCase().endsWith(`/${suffix.toLowerCase()}`);
}
function relationshipPart(basePart) {
    const parts = basePart.split('/');
    const name = parts.pop();
    return `${parts.join('/')}/_rels/${name}.rels`;
}
function officeMainPart(archive, read, expectedPart, expectedContentType) {
    const contentTypes = markupSource(read('[Content_Types].xml'));
    let declared = false;
    for (const match of contentTypes.matchAll(/<(?:[A-Za-z_][\w.-]*:)?Override\b([^>]*)\/?>/g)) {
        const partName = attribute(match[1], 'PartName');
        const contentType = attribute(match[1], 'ContentType');
        if (!partName || !partName.startsWith('/') || !contentType)
            fail('Office content type override is invalid');
        let decoded;
        try {
            decoded = decodeURIComponent(partName.slice(1));
        }
        catch {
            fail('Office content type part name has invalid escaping');
        }
        const part = canonicalPart(decoded).toLowerCase();
        if (part !== expectedPart.toLowerCase())
            continue;
        if (declared || contentType.toLowerCase() !== expectedContentType.toLowerCase())
            fail('Office main part content type is duplicate or unsupported');
        declared = true;
    }
    if (!declared)
        fail('Office main part content type is missing');
    const mainRelationships = relationships(read('_rels/.rels')).filter(relation => relationshipType(relation, 'officeDocument'));
    if (mainRelationships.length !== 1 || mainRelationships[0].external)
        fail('Office package must have exactly one local officeDocument relationship');
    const main = resolveTarget('', mainRelationships[0].target);
    if (main.toLowerCase() !== expectedPart.toLowerCase())
        fail('Office officeDocument relationship does not target the expected main part');
    return main;
}
function reachableTextParts(archive, read, main, kind) {
    const relsName = relationshipPart(main);
    const parts = new Set(kind === 'docx' ? [main.toLowerCase()] : []);
    if (!archive.entries.has(relsName.toLowerCase())) {
        if (kind === 'pptx')
            fail('PPTX presentation relationships are missing');
        return [...parts];
    }
    const textTypes = kind === 'docx' ? [
        { suffix: 'header', pattern: /^word\/header\d+\.xml$/ },
        { suffix: 'footer', pattern: /^word\/footer\d+\.xml$/ },
        { suffix: 'footnotes', pattern: /^word\/footnotes\.xml$/ },
        { suffix: 'endnotes', pattern: /^word\/endnotes\.xml$/ },
        { suffix: 'comments', pattern: /^word\/comments\.xml$/ },
    ] : [{ suffix: 'slide', pattern: /^ppt\/slides\/slide\d+\.xml$/ }];
    for (const relation of relationships(read(relsName))) {
        const textType = textTypes.find(candidate => relationshipType(relation, candidate.suffix));
        if (!textType)
            continue;
        if (relation.external)
            fail('Office text part relationship must be local');
        const part = resolveTarget(main, relation.target).toLowerCase();
        if (!textType.pattern.test(part))
            fail('Office text relationship targets an invalid part');
        parts.add(part);
    }
    if (kind === 'pptx' && parts.size === 0)
        fail('PPTX has no related slides');
    return [...parts];
}
function workbookSheets(archive, read) {
    const workbook = markupSource(read('xl/workbook.xml'));
    const rels = new Map(relationships(read('xl/_rels/workbook.xml.rels')).map(relation => [relation.id, relation]));
    const sheets = [];
    for (const match of workbook.matchAll(/<(?:[A-Za-z_][\w.-]*:)?sheet\b([^>]*)\/?>/g)) {
        const name = attribute(match[1], 'name');
        const id = attribute(match[1], 'id');
        const relation = id ? rels.get(id) : undefined;
        if (!name || !relation || relation.external || !relationshipType(relation, 'worksheet'))
            fail('Office workbook sheet is missing a local worksheet relationship');
        sheets.push({ name, part: resolveTarget('xl/workbook.xml', relation.target) });
    }
    if (sheets.length === 0)
        fail('Office workbook has no sheets');
    let shared;
    for (const relation of rels.values()) {
        if (relation.external || !relationshipType(relation, 'sharedStrings'))
            continue;
        const part = resolveTarget('xl/workbook.xml', relation.target);
        if (part.toLowerCase() === 'xl/sharedstrings.xml')
            shared = part;
    }
    return { sheets, shared };
}
function sharedStrings(xml) {
    const values = [];
    for (const match of xml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?si\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?si\s*>/g)) {
        if (values.length >= MAX_SHARED_STRINGS)
            fail('Office shared string limit exceeded');
        values.push(xmlText(match[1]));
    }
    return values;
}
function worksheetText(xml, shared) {
    const cells = [];
    for (const match of xml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?c\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?c\s*>/g)) {
        const type = attribute(match[1], 't') ?? '';
        let value = '';
        if (type === 's') {
            const raw = /<(?:[A-Za-z_][\w.-]*:)?v\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?v\s*>/.exec(match[2])?.[1] ?? '';
            if (!/^\d+$/.test(raw))
                fail('Office shared string index is invalid');
            const index = Number.parseInt(raw, 10);
            if (index >= shared.length)
                fail('Office shared string index is out of range');
            value = shared[index];
        }
        else if (type === 'inlineStr') {
            value = xmlText(match[2]);
        }
        else {
            value = decodeEntities(/<(?:[A-Za-z_][\w.-]*:)?v\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?v\s*>/.exec(match[2])?.[1] ?? '');
        }
        if (value.trim() !== '')
            cells.push(value.trim());
    }
    return cells.join(' ');
}
async function extractText(check) {
    const data = await readArchiveFile(check.path);
    if (!data)
        return undefined;
    const extension = check.path.slice(check.path.lastIndexOf('.')).toLowerCase();
    if (extension === '.odp') {
        if (check.entry !== undefined && check.entry.toLowerCase() !== 'content.xml')
            return '';
        const template = await extractOdpWorkedExampleTemplate(data);
        const slides = check.slide === undefined
            ? template.slides
            : template.slides.filter(slide => slide.index === check.slide);
        return slides.flatMap(slide => slide.paragraphs).join('\n');
    }
    const archive = parseArchive(data);
    let selectedBytes = 0;
    const read = (name) => {
        const plain = readEntry(archive, name);
        if (!plain)
            fail(`required Office part is missing: ${name}`);
        selectedBytes += plain.length;
        if (selectedBytes > MAX_SELECTED_BYTES)
            fail('Office selected XML exceeds 32 MiB limit');
        const xml = new TextDecoder('utf-8', { fatal: true }).decode(plain);
        validateXml(xml);
        return xml;
    };
    if (extension === '.docx') {
        const main = officeMainPart(archive, read, 'word/document.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml');
        const reachable = reachableTextParts(archive, read, main, 'docx');
        const names = check.entry === undefined ? reachable : [canonicalPart(check.entry).toLowerCase()];
        return names.filter(name => reachable.includes(name)).map(name => xmlText(read(name))).join('\n');
    }
    if (extension === '.pptx') {
        const main = officeMainPart(archive, read, 'ppt/presentation.xml', 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml');
        const reachable = reachableTextParts(archive, read, main, 'pptx');
        const names = check.entry === undefined
            ? [...reachable].sort((a, b) => Number(a.match(/slide(\d+)/)?.[1]) - Number(b.match(/slide(\d+)/)?.[1]))
            : [canonicalPart(check.entry).toLowerCase()];
        return names.filter(name => reachable.includes(name)).map(name => xmlText(read(name))).join('\n');
    }
    officeMainPart(archive, read, 'xl/workbook.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml');
    const workbook = workbookSheets(archive, read);
    const shared = workbook.shared ? sharedStrings(read(workbook.shared)) : [];
    const selected = check.sheet === undefined ? workbook.sheets : workbook.sheets.filter(sheet => sheet.name === check.sheet);
    const allowed = new Set(workbook.sheets.map(sheet => sheet.part.toLowerCase()));
    if (check.entry !== undefined && !allowed.has(canonicalPart(check.entry).toLowerCase()))
        return '';
    const parts = check.entry === undefined ? selected.map(sheet => sheet.part) : [canonicalPart(check.entry)];
    return parts.map(part => worksheetText(read(part), shared)).join('\n');
}
export async function evaluateOfficeTextContains(check) {
    const text = await extractText(check);
    if (text === undefined)
        return { pass: false, evidence: `officeTextContains failed: ${check.path}` };
    const pass = text.toLowerCase().includes(check.contains.toLowerCase());
    const selector = check.entry !== undefined ? ` entry=${check.entry}` : check.sheet !== undefined ? ` sheet=${check.sheet}` : check.slide !== undefined ? ` slide=${check.slide}` : '';
    return { pass, evidence: `officeTextContains ${pass ? 'passed' : 'failed'}: ${check.path}${selector}` };
}
