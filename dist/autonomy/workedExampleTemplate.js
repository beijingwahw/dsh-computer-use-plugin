import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { openOfficePackage } from './officePackage.js';
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_SELECTED_BYTES = 32 * 1024 * 1024;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const PRESENTATION = 'ppt/presentation.xml';
const PRESENTATION_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const THEME_COLORS = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folhlink'];
export class PptxWorkedExampleTemplateError extends Error {
    kind;
    constructor(kind, message) {
        super(message);
        this.name = 'PptxWorkedExampleTemplateError';
        this.kind = kind;
    }
}
function fail(kind, message) {
    throw new PptxWorkedExampleTemplateError(kind, message);
}
function integerOption(value, fallback, maximum, name) {
    if (value === undefined)
        return fallback;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > maximum) {
        fail('invalid-options', `${name} must be an integer between 1 and ${maximum}`);
    }
    return value;
}
function validateOptions(options) {
    if (!options || typeof options !== 'object' || Array.isArray(options))
        fail('invalid-options', 'options must be an object');
    const allowed = new Set(['source', 'maxBytes', 'maxSelectedParts', 'maxSelectedBytes', 'maxXmlTokens', 'maxSlides', 'maxMasters', 'maxLayouts', 'maxThemes', 'maxFonts', 'maxColors']);
    for (const key of Object.keys(options))
        if (!allowed.has(key))
            fail('invalid-options', `unknown option: ${key}`);
    const source = options.source ?? 'pptx-worked-example';
    if (typeof source !== 'string' || source.trim() === '' || source.trim() !== source || source.length > 128 || /[\u0000-\u001f\u007f]/.test(source)) {
        fail('invalid-options', 'source must be a trimmed bounded string without control characters');
    }
    return {
        source,
        maxBytes: integerOption(options.maxBytes, MAX_ARCHIVE_BYTES, MAX_ARCHIVE_BYTES, 'maxBytes'),
        maxSelectedParts: integerOption(options.maxSelectedParts, 256, 512, 'maxSelectedParts'),
        maxSelectedBytes: integerOption(options.maxSelectedBytes, MAX_SELECTED_BYTES, MAX_SELECTED_BYTES, 'maxSelectedBytes'),
        maxXmlTokens: integerOption(options.maxXmlTokens, 1000000, 2000000, 'maxXmlTokens'),
        maxSlides: integerOption(options.maxSlides, 128, 128, 'maxSlides'),
        maxMasters: integerOption(options.maxMasters, 128, 128, 'maxMasters'),
        maxLayouts: integerOption(options.maxLayouts, 512, 512, 'maxLayouts'),
        maxThemes: integerOption(options.maxThemes, 128, 128, 'maxThemes'),
        maxFonts: integerOption(options.maxFonts, 256, 512, 'maxFonts'),
        maxColors: integerOption(options.maxColors, 256, 512, 'maxColors'),
    };
}
function decodeEntities(text) {
    if (/&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);)/.test(text))
        fail('invalid-xml', 'unsupported XML entity');
    return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_whole, entity) => {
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
            fail('invalid-xml', 'invalid XML character reference');
        return String.fromCodePoint(value);
    });
}
function parseAttributes(source) {
    const attrs = new Map();
    const pattern = /([A-Za-z_][\w:.-]*)\s*=\s*(["'])([\s\S]*?)\2/g;
    let cursor = 0;
    for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
        if (source.slice(cursor, match.index).trim() !== '')
            fail('invalid-xml', 'malformed XML attributes');
        const qualifiedName = match[1].toLowerCase();
        if (qualifiedName === 'xmlns' || qualifiedName.startsWith('xmlns:')) {
            cursor = pattern.lastIndex;
            continue;
        }
        const name = qualifiedName;
        if (attrs.has(name))
            fail('invalid-xml', `duplicate XML attribute: ${name}`);
        attrs.set(name, decodeEntities(match[3]));
        cursor = pattern.lastIndex;
    }
    if (source.slice(cursor).trim() !== '')
        fail('invalid-xml', 'malformed XML attributes');
    return attrs;
}
function parseXml(xml, part, budget, maxTokens) {
    if (xml.length > MAX_ENTRY_BYTES || /<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(xml))
        fail('invalid-xml', `unsupported or oversized XML part: ${part}`);
    const tags = [];
    const stack = [];
    let rootSeen = false;
    let cursor = 0;
    const pattern = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<[^>]*>/g;
    for (let match = pattern.exec(xml); match; match = pattern.exec(xml)) {
        if (stack.length === 0 && xml.slice(cursor, match.index).trim() !== '')
            fail('invalid-xml', `text outside root element in ${part}`);
        cursor = pattern.lastIndex;
        if (++budget.tokens > maxTokens)
            fail('xml-token-limit', 'PPTX XML token limit exceeded');
        const token = match[0];
        if (token.startsWith('<!--') || token.startsWith('<?'))
            continue;
        const parsed = /^<\s*(\/?)\s*([A-Za-z_][\w:.-]*)([\s\S]*?)(\/?)\s*>$/.exec(token);
        if (!parsed)
            fail('invalid-xml', `malformed XML tag in ${part}`);
        const closing = parsed[1] === '/';
        const selfClosing = !closing && parsed[4] === '/';
        const local = parsed[2].split(':').pop().toLowerCase();
        if (closing) {
            if (stack.pop() !== local)
                fail('invalid-xml', `mismatched XML close tag in ${part}`);
            tags.push({ local, attrs: new Map(), depth: stack.length + 1, closing: true, selfClosing: false });
        }
        else {
            if (stack.length === 0) {
                if (rootSeen)
                    fail('invalid-xml', `multiple root elements in ${part}`);
                rootSeen = true;
            }
            tags.push({ local, attrs: parseAttributes(parsed[3]), depth: stack.length + 1, closing: false, selfClosing });
            if (!selfClosing)
                stack.push(local);
        }
    }
    if (stack.length !== 0)
        fail('invalid-xml', `unclosed XML tag in ${part}`);
    if (xml.slice(cursor).trim() !== '')
        fail('invalid-xml', `text outside root element in ${part}`);
    return tags;
}
function canonicalPart(name) {
    if (name.length === 0 || name.length > 1024 || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
        fail('invalid-part', 'PPTX part must be a bounded relative package path');
    }
    const parts = name.split('/');
    if (parts.some(part => part === '' || part === '.' || part === '..'))
        fail('invalid-part', 'PPTX part contains an unsafe path segment');
    return name.toLowerCase();
}
function relationshipPart(part) {
    const segments = part.split('/');
    const name = segments.pop();
    return `${segments.join('/')}/_rels/${name}.rels`;
}
function resolveTarget(owner, target) {
    if (!target || target.length > 1024 || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(target) || target.startsWith('//') || /[?#]/.test(target) || target.includes('\\')) {
        fail('invalid-relationship', 'PPTX relationship target is external or invalid');
    }
    let decoded;
    try {
        decoded = decodeURIComponent(target);
    }
    catch {
        fail('invalid-relationship', 'PPTX relationship target has invalid escaping');
    }
    if (decoded.startsWith('/'))
        return canonicalPart(decoded.slice(1));
    const parts = owner.split('/').slice(0, -1);
    for (const segment of decoded.split('/')) {
        if (segment === '' || segment === '.')
            continue;
        if (segment === '..') {
            if (parts.length === 0)
                fail('invalid-relationship', 'PPTX relationship target escapes the package root');
            parts.pop();
        }
        else
            parts.push(segment);
    }
    return canonicalPart(parts.join('/'));
}
function parseRelationships(tags, owner) {
    const values = [];
    const ids = new Set();
    for (const tag of tags) {
        if (tag.closing || tag.local !== 'relationship')
            continue;
        const id = tag.attrs.get('id');
        const type = tag.attrs.get('type');
        const target = tag.attrs.get('target');
        const mode = tag.attrs.get('targetmode')?.toLowerCase();
        if (!id || !type || !target || ids.has(id))
            fail('invalid-relationship', 'PPTX relationship is malformed or has a duplicate Id');
        if (mode === 'external')
            fail('external-relationship', 'PPTX style evidence does not follow external relationships');
        if (mode !== undefined && mode !== 'internal')
            fail('invalid-relationship', 'PPTX relationship TargetMode is invalid');
        ids.add(id);
        values.push({ id, type, suffix: type.slice(type.lastIndexOf('/') + 1).toLowerCase(), target: resolveTarget(owner, target) });
    }
    return values;
}
function oneRelationship(relations, suffix, label) {
    const matches = relations.filter(relation => relation.suffix === suffix);
    if (matches.length !== 1)
        fail('invalid-relationship', `${label} must have exactly one ${suffix} relationship`);
    return matches[0];
}
function relationshipId(tag) {
    return tag.attrs.get('r:id') ?? [...tag.attrs].find(([name]) => name.endsWith(':id'))?.[1];
}
function orderedIds(tags, listName, itemName) {
    const listDepth = tags.find(tag => !tag.closing && tag.local === listName)?.depth;
    if (listDepth === undefined)
        fail('invalid-presentation', `PPTX presentation is missing ${listName}`);
    const ids = [];
    for (const tag of tags) {
        if (tag.closing || tag.depth !== listDepth + 1 || tag.local !== itemName)
            continue;
        const id = relationshipId(tag);
        if (!id || ids.includes(id))
            fail('invalid-presentation', `PPTX ${itemName} identity is missing or duplicated`);
        ids.push(id);
    }
    if (ids.length === 0)
        fail('invalid-presentation', `PPTX ${listName} is empty`);
    return ids;
}
function optionalName(tags) {
    const name = tags.find(tag => !tag.closing && tag.local === 'csld')?.attrs.get('name');
    if (name === undefined)
        return undefined;
    if (name.length === 0 || name.length > 256 || /[\u0000-\u001f\u007f]/.test(name))
        fail('invalid-xml', 'PPTX style name is invalid');
    return name;
}
function placeholders(tags) {
    const values = [];
    for (const tag of tags) {
        if (tag.closing || tag.local !== 'ph')
            continue;
        const type = tag.attrs.get('type') ?? 'obj';
        const rawIndex = tag.attrs.get('idx');
        if (type.length === 0 || type.length > 64 || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(type))
            fail('invalid-xml', 'PPTX placeholder type is invalid');
        if (rawIndex !== undefined && (!/^\d+$/.test(rawIndex) || Number(rawIndex) > 65535))
            fail('invalid-xml', 'PPTX placeholder index is invalid');
        values.push({ type, ...(rawIndex !== undefined ? { index: Number(rawIndex) } : {}) });
        if (values.length > 512)
            fail('layout-limit', 'PPTX layout placeholder limit exceeded');
    }
    return values;
}
function themeStyle(tags) {
    const colors = [];
    let colorName;
    let fontRole;
    let majorFont;
    let minorFont;
    for (const tag of tags) {
        if (tag.closing) {
            if (THEME_COLORS.includes(tag.local))
                colorName = undefined;
            if (tag.local === 'majorfont')
                fontRole = undefined;
            if (tag.local === 'minorfont')
                fontRole = undefined;
            continue;
        }
        if (THEME_COLORS.includes(tag.local))
            colorName = tag.local;
        if (tag.local === 'majorfont')
            fontRole = 'major';
        if (tag.local === 'minorfont')
            fontRole = 'minor';
        if (colorName !== undefined && (tag.local === 'srgbclr' || tag.local === 'sysclr')) {
            const value = tag.attrs.get(tag.local === 'srgbclr' ? 'val' : 'lastclr') ?? tag.attrs.get('val');
            if (!value)
                fail('invalid-theme', 'PPTX theme color has no value');
            const normalized = /^[0-9a-fA-F]{6}$/.test(value) ? `#${value.toUpperCase()}` : value.length <= 64 ? value : fail('invalid-theme', 'PPTX theme color is too long');
            colors.push({ name: colorName, value: normalized });
            colorName = undefined;
        }
        if (fontRole !== undefined && tag.local === 'latin') {
            const typeface = tag.attrs.get('typeface');
            if (!typeface || typeface.length > 200 || /[\u0000-\u001f\u007f]/.test(typeface))
                fail('invalid-theme', 'PPTX theme font is invalid');
            if (fontRole === 'major')
                majorFont = typeface;
            else
                minorFont = typeface;
            fontRole = undefined;
        }
    }
    return { ...(majorFont !== undefined ? { majorFont } : {}), ...(minorFont !== undefined ? { minorFont } : {}), colors };
}
function explicitValue(tag) {
    if (tag.local === 'latin') {
        const value = tag.attrs.get('typeface');
        return value && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value) ? value : undefined;
    }
    if (tag.local === 'srgbclr') {
        const value = tag.attrs.get('val');
        return value && /^[0-9a-fA-F]{6}$/.test(value) ? `#${value.toUpperCase()}` : undefined;
    }
    return undefined;
}
export async function extractPptxWorkedExampleTemplate(bytes, options = {}) {
    const validated = validateOptions(options);
    if (!(bytes instanceof Uint8Array))
        fail('invalid-input', 'PPTX worked example must be Uint8Array bytes');
    if (bytes.length === 0 || bytes.length > validated.maxBytes)
        fail('invalid-input', 'PPTX worked example byte size is outside its limit');
    const snapshot = Buffer.from(bytes);
    let archive;
    try {
        archive = openOfficePackage(snapshot);
    }
    catch (error) {
        if (error instanceof PptxWorkedExampleTemplateError)
            throw error;
        fail('invalid-package', error instanceof Error ? error.message : 'invalid PPTX package');
    }
    const xmlCache = new Map();
    const selected = new Map();
    const tokenBudget = { tokens: 0 };
    let selectedBytes = 0;
    const xml = (requested) => {
        const part = canonicalPart(requested);
        const cached = xmlCache.get(part);
        if (cached)
            return cached;
        if (selected.size >= validated.maxSelectedParts)
            fail('selected-part-limit', 'PPTX selected part limit exceeded');
        let plain;
        try {
            plain = archive.read(part);
        }
        catch (error) {
            fail('invalid-package', error instanceof Error ? error.message : 'invalid PPTX package entry');
        }
        if (!plain)
            fail('missing-part', `required PPTX part is missing: ${part}`);
        selectedBytes += plain.length;
        if (selectedBytes > validated.maxSelectedBytes)
            fail('selected-byte-limit', 'PPTX selected XML byte limit exceeded');
        let text;
        try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(plain);
        }
        catch {
            fail('invalid-xml', `PPTX part is not valid UTF-8: ${part}`);
        }
        const tags = parseXml(text, part, tokenBudget, validated.maxXmlTokens);
        xmlCache.set(part, tags);
        selected.set(part, { bytes: plain.length, sha256: createHash('sha256').update(plain).digest('hex') });
        return tags;
    };
    const contentTypes = xml('[content_types].xml');
    let mainDeclared = false;
    for (const tag of contentTypes) {
        if (tag.closing || tag.local !== 'override')
            continue;
        const partName = tag.attrs.get('partname');
        if (!partName?.startsWith('/'))
            fail('invalid-content-type', 'PPTX content type PartName is invalid');
        let decodedPart;
        try {
            decodedPart = decodeURIComponent(partName.slice(1));
        }
        catch {
            fail('invalid-content-type', 'PPTX content type PartName has invalid escaping');
        }
        if (canonicalPart(decodedPart) !== PRESENTATION)
            continue;
        if (mainDeclared || tag.attrs.get('contenttype')?.toLowerCase() !== PRESENTATION_CONTENT_TYPE.toLowerCase())
            fail('invalid-content-type', 'PPTX main content type is duplicate or unsupported');
        mainDeclared = true;
    }
    if (!mainDeclared)
        fail('invalid-content-type', 'PPTX main content type is missing');
    const rootRelations = parseRelationships(xml('_rels/.rels'), '');
    const main = oneRelationship(rootRelations, 'officedocument', 'PPTX package root');
    if (main.target !== PRESENTATION)
        fail('invalid-presentation', 'PPTX officeDocument relationship does not target ppt/presentation.xml');
    const presentation = xml(PRESENTATION);
    const presentationRels = parseRelationships(xml(relationshipPart(PRESENTATION)), PRESENTATION);
    const relationMap = new Map(presentationRels.map(relation => [relation.id, relation]));
    const masterIds = orderedIds(presentation, 'sldmasteridlst', 'sldmasterid');
    const slideIds = orderedIds(presentation, 'sldidlst', 'sldid');
    if (masterIds.length > validated.maxMasters)
        fail('master-limit', 'PPTX master limit exceeded');
    if (slideIds.length > validated.maxSlides)
        fail('slide-limit', 'PPTX slide limit exceeded');
    const masters = [];
    const layouts = [];
    const slides = [];
    const themes = new Map();
    const masterParts = new Set();
    const layoutOwners = new Map();
    const slideParts = new Set();
    for (const id of masterIds) {
        const relation = relationMap.get(id);
        if (!relation || relation.suffix !== 'slidemaster')
            fail('invalid-presentation', 'PPTX master identity has no slideMaster relationship');
        if (masterParts.has(relation.target))
            fail('invalid-presentation', 'PPTX master relationship is duplicated');
        masterParts.add(relation.target);
        const masterTags = xml(relation.target);
        const masterRels = parseRelationships(xml(relationshipPart(relation.target)), relation.target);
        const theme = oneRelationship(masterRels, 'theme', 'PPTX slide master');
        const layoutRelations = masterRels.filter(candidate => candidate.suffix === 'slidelayout');
        if (layoutRelations.length === 0)
            fail('invalid-relationship', 'PPTX slide master has no layouts');
        if (layouts.length + layoutRelations.length > validated.maxLayouts)
            fail('layout-limit', 'PPTX layout limit exceeded');
        const themeValue = themes.get(theme.target) ?? { part: theme.target, ...themeStyle(xml(theme.target)) };
        themes.set(theme.target, themeValue);
        if (themes.size > validated.maxThemes)
            fail('theme-limit', 'PPTX theme limit exceeded');
        const layoutParts = [];
        for (const layoutRelation of layoutRelations) {
            if (layoutOwners.has(layoutRelation.target))
                fail('invalid-relationship', 'PPTX layout is shared by multiple masters');
            const layoutTags = xml(layoutRelation.target);
            const layoutRels = parseRelationships(xml(relationshipPart(layoutRelation.target)), layoutRelation.target);
            const owner = oneRelationship(layoutRels, 'slidemaster', 'PPTX slide layout');
            if (owner.target !== relation.target)
                fail('invalid-relationship', 'PPTX layout master back-reference disagrees');
            layoutOwners.set(layoutRelation.target, relation.target);
            layoutParts.push(layoutRelation.target);
            layouts.push({
                part: layoutRelation.target,
                ...(optionalName(layoutTags) !== undefined ? { name: optionalName(layoutTags) } : {}),
                masterPart: relation.target,
                placeholders: placeholders(layoutTags),
            });
        }
        const name = optionalName(masterTags);
        masters.push({ part: relation.target, ...(name !== undefined ? { name } : {}), themePart: theme.target, layoutParts });
    }
    for (const id of slideIds) {
        const relation = relationMap.get(id);
        if (!relation || relation.suffix !== 'slide')
            fail('invalid-presentation', 'PPTX slide identity has no slide relationship');
        if (slideParts.has(relation.target))
            fail('invalid-presentation', 'PPTX slide relationship is duplicated');
        slideParts.add(relation.target);
        const slideTags = xml(relation.target);
        const slideRels = parseRelationships(xml(relationshipPart(relation.target)), relation.target);
        const layout = oneRelationship(slideRels, 'slidelayout', 'PPTX slide');
        if (!layoutOwners.has(layout.target))
            fail('invalid-relationship', 'PPTX slide references an unknown layout');
        slides.push({
            part: relation.target,
            layoutPart: layout.target,
            shapeCount: slideTags.filter(tag => !tag.closing && tag.local === 'sp').length,
            placeholderTypes: slideTags.filter(tag => !tag.closing && tag.local === 'ph').map(tag => tag.attrs.get('type') ?? 'obj'),
            explicitFontCount: slideTags.filter(tag => !tag.closing && explicitValue(tag) !== undefined && tag.local === 'latin').length,
            explicitColorCount: slideTags.filter(tag => !tag.closing && explicitValue(tag) !== undefined && tag.local === 'srgbclr').length,
        });
    }
    const primaryTheme = themes.values().next().value;
    if (!primaryTheme)
        fail('invalid-theme', 'PPTX has no theme evidence');
    const fontUses = new Map();
    const colorUses = new Map();
    const addFont = (typeface, role) => {
        const current = fontUses.get(typeface) ?? { uses: 0, themeRoles: [] };
        current.uses++;
        if (role !== undefined && !current.themeRoles.includes(role))
            current.themeRoles.push(role);
        fontUses.set(typeface, current);
        if (fontUses.size > validated.maxFonts)
            fail('font-limit', 'PPTX font limit exceeded');
    };
    const addColor = (value, source) => {
        const current = colorUses.get(value) ?? { uses: 0, sources: [] };
        current.uses++;
        if (!current.sources.includes(source))
            current.sources.push(source);
        colorUses.set(value, current);
        if (colorUses.size > validated.maxColors)
            fail('color-limit', 'PPTX color limit exceeded');
    };
    for (const theme of themes.values()) {
        if (theme.majorFont !== undefined)
            addFont(theme.majorFont, 'major');
        if (theme.minorFont !== undefined)
            addFont(theme.minorFont, 'minor');
        for (const color of theme.colors)
            addColor(color.value, 'theme');
    }
    for (const [part, tags] of xmlCache) {
        if (part === '[content_types].xml' || part.endsWith('.rels') || themes.has(part))
            continue;
        for (const tag of tags) {
            if (tag.closing)
                continue;
            const value = explicitValue(tag);
            if (value === undefined)
                continue;
            if (tag.local === 'latin')
                addFont(value);
            if (tag.local === 'srgbclr')
                addColor(value, 'explicit');
        }
    }
    return {
        schemaVersion: 1,
        source: validated.source,
        automaticApplication: false,
        package: {
            sha256: createHash('sha256').update(snapshot).digest('hex'),
            bytes: snapshot.length,
            slideCount: slides.length,
            masterCount: masters.length,
            layoutCount: layouts.length,
            themeCount: themes.size,
            selectedPartCount: selected.size,
            selectedBytes,
            truncated: false,
        },
        themes: [...themes.values()],
        masters,
        layouts,
        slides,
        fonts: [...fontUses].map(([typeface, value]) => ({ typeface, ...value })).sort((a, b) => a.typeface.localeCompare(b.typeface)),
        colors: [...colorUses].map(([value, usage]) => ({ value, ...usage })).sort((a, b) => a.value.localeCompare(b.value)),
        parts: [...selected].map(([part, evidence]) => ({ part, ...evidence })).sort((a, b) => a.part.localeCompare(b.part)),
    };
}
export class PptxWorkedExampleInstantiationError extends Error {
    kind;
    constructor(kind, message) {
        super(message);
        this.name = 'PptxWorkedExampleInstantiationError';
        this.kind = kind;
    }
}
function instantiationFail(kind, message) {
    throw new PptxWorkedExampleInstantiationError(kind, message);
}
function validXmlText(value) {
    for (const character of value) {
        const point = character.codePointAt(0);
        if (point === 9 || point === 10 || point === 13)
            continue;
        if (point < 0x20 || point > 0x10ffff || point === 0xfffe || point === 0xffff || (point >= 0xd800 && point <= 0xdfff))
            return false;
    }
    return true;
}
function validateInstantiationOptions(options) {
    if (!options || typeof options !== 'object' || Array.isArray(options))
        instantiationFail('invalid-options', 'options must be an object');
    const allowed = new Set(['source', 'replacements', 'maxOutputBytes']);
    for (const key of Object.keys(options))
        if (!allowed.has(key))
            instantiationFail('invalid-options', `unknown option: ${key}`);
    const source = options.source ?? 'pptx-worked-example-instantiated';
    if (typeof source !== 'string' || source.trim() === '' || source.trim() !== source || source.length > 128 || /[\u0000-\u001f\u007f]/.test(source)) {
        instantiationFail('invalid-options', 'source must be a trimmed bounded string without control characters');
    }
    const maxOutputBytes = options.maxOutputBytes ?? MAX_SELECTED_BYTES;
    if (typeof maxOutputBytes !== 'number' || !Number.isInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > MAX_SELECTED_BYTES) {
        instantiationFail('invalid-options', `maxOutputBytes must be an integer between 1 and ${MAX_SELECTED_BYTES}`);
    }
    if (!Array.isArray(options.replacements) || options.replacements.length === 0 || options.replacements.length > 256) {
        instantiationFail('invalid-options', 'replacements must contain between 1 and 256 rules');
    }
    const seen = new Set();
    const replacements = options.replacements.map((rule, index) => {
        if (!rule || typeof rule !== 'object' || Array.isArray(rule))
            instantiationFail('invalid-options', `replacement ${index} must be an object`);
        for (const key of Object.keys(rule))
            if (!['from', 'to', 'all', 'slide'].includes(key))
                instantiationFail('invalid-options', `unknown replacement option: ${key}`);
        if (typeof rule.from !== 'string' || rule.from.length === 0 || rule.from.length > 4096 || !validXmlText(rule.from)) {
            instantiationFail('invalid-options', `replacement ${index} from must be bounded valid XML text`);
        }
        if (typeof rule.to !== 'string' || rule.to.length > 16384 || !validXmlText(rule.to)) {
            instantiationFail('invalid-options', `replacement ${index} to must be bounded valid XML text`);
        }
        if (rule.all !== undefined && typeof rule.all !== 'boolean')
            instantiationFail('invalid-options', `replacement ${index} all must be boolean`);
        if (rule.slide !== undefined && (typeof rule.slide !== 'number' || !Number.isInteger(rule.slide) || rule.slide < 1 || rule.slide > 128)) {
            instantiationFail('invalid-options', `replacement ${index} slide must be an integer between 1 and 128`);
        }
        if (seen.has(rule.from))
            instantiationFail('invalid-options', `duplicate replacement source: ${rule.from}`);
        seen.add(rule.from);
        return { from: rule.from, to: rule.to, ...(rule.all !== undefined ? { all: rule.all } : {}), ...(rule.slide !== undefined ? { slide: rule.slide } : {}) };
    });
    return { source, replacements, maxOutputBytes };
}
function escapeXmlText(value) {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function paragraphRuns(xml, paragraphStart, paragraphEnd) {
    const body = xml.slice(paragraphStart, paragraphEnd);
    const runs = [];
    const pattern = /<([A-Za-z_][\w.-]*:)?t\b[^>]*>([\s\S]*?)<\/\1t\s*>/g;
    for (let match = pattern.exec(body); match; match = pattern.exec(body)) {
        runs.push({
            start: paragraphStart + match.index,
            end: paragraphStart + match.index + match[0].length,
            contentStart: paragraphStart + match.index + match[0].indexOf('>') + 1,
            contentEnd: paragraphStart + match.index + match[0].lastIndexOf('<'),
        });
    }
    return runs;
}
function decodedRun(xml, run) {
    const raw = xml.slice(run.contentStart, run.contentEnd);
    if (/&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);)/.test(raw))
        instantiationFail('invalid-xml', 'unsupported PPTX text entity');
    let text = '';
    const offsets = [];
    const pattern = /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);|[\s\S]/g;
    try {
        for (let match = pattern.exec(raw); match; match = pattern.exec(raw)) {
            const decoded = match[1] === undefined ? match[0] : decodeEntities(match[0]);
            for (let index = 0; index < decoded.length; index++) {
                text += decoded[index];
                offsets.push(run.contentStart - run.start + match.index);
            }
        }
    }
    catch (error) {
        if (error instanceof PptxWorkedExampleTemplateError)
            instantiationFail('invalid-xml', `invalid PPTX text entity: ${error.message}`);
        throw error;
    }
    return { text, offsets };
}
function applyParagraphMatches(xml, runs, matches) {
    const runEdits = new Map();
    for (const match of matches) {
        const overlapping = runs.filter(run => run.end > match.start && run.start < match.end);
        if (overlapping.length === 0)
            instantiationFail('invalid-xml', 'matched PPTX paragraph has no text runs');
        const first = overlapping[0];
        for (const run of overlapping) {
            const runMatchStart = Math.max(match.start, run.start) - run.start;
            const runMatchEnd = Math.min(match.end, run.end) - run.start;
            const contentStart = run.contentStart - run.start;
            const contentEnd = run.contentEnd - run.start;
            const localStart = Math.max(0, runMatchStart - contentStart);
            const localEnd = Math.min(contentEnd - contentStart, runMatchEnd - contentStart);
            const edits = runEdits.get(run) ?? [];
            edits.push({ start: localStart, end: localEnd, text: run === first ? escapeXmlText(match.to) : '' });
            runEdits.set(run, edits);
        }
    }
    const edits = [];
    for (const [run, localEdits] of runEdits) {
        const original = xml.slice(run.contentStart, run.contentEnd);
        let text = original;
        for (const edit of localEdits.sort((a, b) => b.start - a.start)) {
            text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
        }
        edits.push({ start: run.contentStart, end: run.contentEnd, text });
    }
    let output = xml;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
        output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
    }
    return output;
}
function zipStored(entries) {
    if (entries.length === 0 || entries.length > 4096)
        instantiationFail('output-limit', 'PPTX output entry count is outside its limit');
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name, 'utf8');
        if (name.length > 0xffff || entry.data.length > 0xffffffff)
            instantiationFail('output-limit', 'PPTX output entry is too large');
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
export async function instantiatePptxWorkedExample(bytes, options) {
    const validated = validateInstantiationOptions(options);
    if (!(bytes instanceof Uint8Array))
        instantiationFail('invalid-input', 'PPTX worked example must be Uint8Array bytes');
    if (bytes.length === 0 || bytes.length > MAX_ARCHIVE_BYTES)
        instantiationFail('invalid-input', 'PPTX worked example byte size is outside its limit');
    const snapshot = Buffer.from(bytes);
    let template;
    let entries;
    try {
        template = await extractPptxWorkedExampleTemplate(snapshot, { maxSelectedParts: 512 });
        entries = openOfficePackage(snapshot).entries();
    }
    catch (error) {
        if (error instanceof PptxWorkedExampleInstantiationError)
            throw error;
        instantiationFail('invalid-package', error instanceof Error ? error.message : 'invalid PPTX package');
    }
    const changed = new Map();
    const replacementEvidence = [];
    for (const rule of validated.replacements) {
        if (rule.slide !== undefined && rule.slide > template.slides.length)
            instantiationFail('invalid-options', 'replacement slide is outside the presentation');
        const selectedSlides = template.slides.filter((_slide, index) => rule.slide === undefined || rule.slide === index + 1);
        const matches = [];
        for (const slide of selectedSlides) {
            const plain = changed.get(slide.part) ?? entries.find(entry => entry.name.toLowerCase() === slide.part).data;
            const xml = plain.toString('utf8');
            const paragraphs = /<([A-Za-z_][\w.-]*:)?p\b[^>]*>[\s\S]*?<\/\1p\s*>/g;
            for (let paragraph = paragraphs.exec(xml); paragraph; paragraph = paragraphs.exec(xml)) {
                const runs = paragraphRuns(xml, paragraph.index, paragraph.index + paragraph[0].length);
                const decoded = runs.map(run => decodedRun(xml, run));
                const text = decoded.map(run => run.text).join('');
                let cursor = 0;
                for (;;) {
                    const start = text.indexOf(rule.from, cursor);
                    if (start < 0)
                        break;
                    const end = start + rule.from.length;
                    let absoluteStart = 0;
                    let remaining = start;
                    for (let index = 0; index < runs.length; index++) {
                        const run = runs[index];
                        const value = decoded[index];
                        if (remaining < value.text.length) {
                            absoluteStart = run.start + (value.offsets[remaining] ?? run.contentEnd - run.start);
                            break;
                        }
                        remaining -= value.text.length;
                    }
                    let absoluteEnd = 0;
                    remaining = end;
                    for (let index = 0; index < runs.length; index++) {
                        const run = runs[index];
                        const value = decoded[index];
                        if (remaining <= value.text.length) {
                            absoluteEnd = run.start + (value.offsets[remaining] ?? run.contentEnd - run.start);
                            break;
                        }
                        remaining -= value.text.length;
                    }
                    matches.push({ slide: slide.part, paragraphStart: paragraph.index, paragraphEnd: paragraph.index + paragraph[0].length, runs, start: absoluteStart, end: absoluteEnd, to: rule.to });
                    cursor = end;
                }
            }
        }
        if (matches.length === 0)
            instantiationFail('match-not-found', `replacement source was not found: ${rule.from}`);
        if (matches.length > 1 && rule.all !== true)
            instantiationFail('ambiguous-match', `replacement source has ${matches.length} matches; set all to replace every occurrence`);
        const bySlide = new Map();
        for (const match of matches) {
            const list = bySlide.get(match.slide) ?? [];
            list.push(match);
            bySlide.set(match.slide, list);
        }
        for (const [part, slideMatches] of bySlide) {
            const original = (changed.get(part) ?? entries.find(entry => entry.name.toLowerCase() === part).data).toString('utf8');
            let output = original;
            const paragraphs = new Map();
            for (const match of slideMatches) {
                const list = paragraphs.get(match.paragraphStart) ?? [];
                list.push(match);
                paragraphs.set(match.paragraphStart, list);
            }
            for (const list of [...paragraphs.values()].sort((a, b) => b[0].paragraphStart - a[0].paragraphStart)) {
                output = applyParagraphMatches(output, list[0].runs, list);
            }
            changed.set(part, Buffer.from(output, 'utf8'));
        }
        replacementEvidence.push({ from: rule.from, occurrences: matches.length, slides: [...new Set(matches.map(match => match.slide))] });
    }
    const outputEntries = entries.map(entry => ({ name: entry.name, data: changed.get(entry.name.toLowerCase()) ?? entry.data }));
    const output = zipStored(outputEntries);
    if (output.length > validated.maxOutputBytes)
        instantiationFail('output-limit', 'PPTX output exceeds maxOutputBytes');
    try {
        openOfficePackage(output).entries();
        await extractPptxWorkedExampleTemplate(output, { maxSelectedParts: 512 });
    }
    catch (error) {
        instantiationFail('invalid-output', error instanceof Error ? error.message : 'invalid PPTX output package');
    }
    const changedParts = outputEntries.filter(entry => changed.has(entry.name.toLowerCase())).map(entry => {
        const before = entries.find(candidate => candidate.name === entry.name).data;
        return {
            part: entry.name.toLowerCase(),
            beforeBytes: before.length,
            afterBytes: entry.data.length,
            beforeSha256: createHash('sha256').update(before).digest('hex'),
            afterSha256: createHash('sha256').update(entry.data).digest('hex'),
        };
    }).sort((a, b) => a.part.localeCompare(b.part));
    return {
        schemaVersion: 1,
        source: validated.source,
        bytes: output,
        package: {
            sourceSha256: createHash('sha256').update(snapshot).digest('hex'),
            sourceBytes: snapshot.length,
            sha256: createHash('sha256').update(output).digest('hex'),
            bytes: output.length,
            entryCount: outputEntries.length,
        },
        replacements: replacementEvidence,
        changedParts,
        unchangedPartCount: outputEntries.length - changedParts.length,
    };
}
function validateSlideOptions(options) {
    if (!options || typeof options !== 'object' || Array.isArray(options))
        instantiationFail('invalid-options', 'options must be an object');
    const allowed = new Set(['source', 'templateSlide', 'slideName', 'replacements', 'maxOutputBytes']);
    for (const key of Object.keys(options))
        if (!allowed.has(key))
            instantiationFail('invalid-options', `unknown option: ${key}`);
    const source = options.source ?? 'pptx-worked-example-slide';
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
    if (!Array.isArray(rawReplacements) || rawReplacements.length > 256)
        instantiationFail('invalid-options', 'replacements must contain between 0 and 256 rules');
    const fromValues = new Set();
    const replacements = rawReplacements.map(rule => {
        if (!rule || typeof rule !== 'object' || Array.isArray(rule))
            instantiationFail('invalid-options', 'replacement rule must be an object');
        for (const key of Object.keys(rule))
            if (!['from', 'to', 'all'].includes(key))
                instantiationFail('invalid-options', `unknown replacement option: ${key}`);
        if (typeof rule.from !== 'string' || rule.from.length === 0 || rule.from.length > 4096 || !validXmlText(rule.from)) {
            instantiationFail('invalid-options', 'replacement from must be non-empty bounded XML text');
        }
        if (typeof rule.to !== 'string' || rule.to.length > 16384 || !validXmlText(rule.to)) {
            instantiationFail('invalid-options', 'replacement to must be bounded XML text');
        }
        if (fromValues.has(rule.from))
            instantiationFail('invalid-options', `duplicate replacement source: ${rule.from}`);
        fromValues.add(rule.from);
        if (rule.all !== undefined && typeof rule.all !== 'boolean')
            instantiationFail('invalid-options', `replacement all must be boolean`);
        return { from: rule.from, to: rule.to, ...(rule.all !== undefined ? { all: rule.all } : {}) };
    });
    const maxOutputBytes = options.maxOutputBytes ?? MAX_SELECTED_BYTES;
    if (typeof maxOutputBytes !== 'number' || !Number.isInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > MAX_SELECTED_BYTES) {
        instantiationFail('invalid-options', `maxOutputBytes must be an integer between 1 and ${MAX_SELECTED_BYTES}`);
    }
    return { source, templateSlide: options.templateSlide, replacements, maxOutputBytes, ...(options.slideName !== undefined ? { slideName: options.slideName } : {}) };
}
function escapeXmlAttribute(value) {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function relativePartTarget(owner, target) {
    const from = owner.split('/').slice(0, -1);
    const to = target.split('/');
    while (from.length > 0 && to.length > 0 && from[0] === to[0]) {
        from.shift();
        to.shift();
    }
    return [...from.map(() => '..'), ...to].map(segment => encodeURIComponent(segment)).join('/');
}
function relationshipXml(relation, owner, target) {
    return `<Relationship Id="${escapeXmlAttribute(relation.id)}" Type="${escapeXmlAttribute(relation.type)}" Target="${escapeXmlAttribute(relativePartTarget(owner, target))}"/>`;
}
function appendBeforeClose(xml, local, addition) {
    const pattern = new RegExp(`</([A-Za-z_][\\w.-]*:)?${local}\\s*>`, 'i');
    const match = pattern.exec(xml);
    if (!match)
        instantiationFail('invalid-xml', `PPTX ${local} closing element is missing`);
    return `${xml.slice(0, match.index)}${addition}${xml.slice(match.index)}`;
}
function setSlideName(xml, name) {
    const match = /<([A-Za-z_][\w.-]*:)?cSld\b[^>]*>/i.exec(xml);
    if (!match)
        instantiationFail('invalid-xml', 'PPTX slide cSld element is missing');
    if (/\/\s*>$/.test(match[0]))
        instantiationFail('invalid-xml', 'PPTX slide cSld must contain a shape tree');
    const prefix = match[1] ?? '';
    const attrs = match[0].slice(prefix.length + 5, -1).replace(/\s+name\s*=\s*(?:"[^"]*"|'[^']*')/gi, '').trimEnd();
    const opening = `<${prefix}cSld${attrs ? ` ${attrs}` : ''} name="${escapeXmlAttribute(name)}">`;
    return `${xml.slice(0, match.index)}${opening}${xml.slice(match.index + match[0].length)}`;
}
function allocateClonePart(source, slideIndex, used) {
    const slash = source.lastIndexOf('/');
    const dot = source.lastIndexOf('.');
    const stem = dot > slash ? source.slice(0, dot) : source;
    const extension = dot > slash ? source.slice(dot) : '';
    const mediaStem = /(^|\/)media\/image\d+$/i.test(stem) ? stem.replace(/image\d+$/i, `image${slideIndex}`) : stem;
    const base = `${mediaStem}_dsh${slideIndex}${extension}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate.toLowerCase()))
        candidate = `${base}_${suffix++}`;
    used.add(candidate.toLowerCase());
    return candidate;
}
function allocateSlidePart(index, used) {
    let value = index;
    let candidate = `ppt/slides/slide${value}.xml`;
    while (used.has(candidate))
        candidate = `ppt/slides/slide${++value}.xml`;
    used.add(candidate);
    return candidate;
}
function contentTypeMaps(tags) {
    const defaults = new Map();
    const overrides = new Map();
    for (const tag of tags) {
        if (tag.closing)
            continue;
        if (tag.local === 'default') {
            const extension = tag.attrs.get('extension')?.toLowerCase();
            const contentType = tag.attrs.get('contenttype');
            if (!extension || !contentType || defaults.has(extension))
                instantiationFail('invalid-content-type', 'PPTX Default content type is malformed or duplicated');
            defaults.set(extension, contentType);
        }
        else if (tag.local === 'override') {
            const rawPart = tag.attrs.get('partname');
            const contentType = tag.attrs.get('contenttype');
            if (!rawPart?.startsWith('/') || !contentType)
                instantiationFail('invalid-content-type', 'PPTX Override content type is malformed');
            let decoded;
            try {
                decoded = decodeURIComponent(rawPart.slice(1));
            }
            catch {
                instantiationFail('invalid-content-type', 'PPTX content type PartName has invalid escaping');
            }
            const part = canonicalPart(decoded);
            if (overrides.has(part))
                instantiationFail('invalid-content-type', 'PPTX Override content type is duplicated');
            overrides.set(part, contentType);
        }
    }
    return { defaults, overrides };
}
function contentTypeFor(part, maps) {
    const extension = part.slice(part.lastIndexOf('.') + 1).toLowerCase();
    return maps.overrides.get(part.toLowerCase()) ?? maps.defaults.get(extension);
}
export async function appendPptxWorkedExampleSlide(bytes, options) {
    const validated = validateSlideOptions(options);
    if (!(bytes instanceof Uint8Array))
        instantiationFail('invalid-input', 'PPTX worked example must be Uint8Array bytes');
    if (bytes.length === 0 || bytes.length > MAX_ARCHIVE_BYTES)
        instantiationFail('invalid-input', 'PPTX worked example byte size is outside its limit');
    const snapshot = Buffer.from(bytes);
    let template;
    let entries;
    try {
        template = await extractPptxWorkedExampleTemplate(snapshot, { maxSelectedParts: 512 });
        entries = openOfficePackage(snapshot).entries();
    }
    catch (error) {
        if (error instanceof PptxWorkedExampleInstantiationError)
            throw error;
        instantiationFail('invalid-package', error instanceof Error ? error.message : 'invalid PPTX package');
    }
    if (validated.templateSlide > template.slides.length)
        instantiationFail('invalid-options', 'templateSlide is outside the presentation');
    if (template.slides.length >= 128)
        instantiationFail('output-limit', 'PPTX output cannot exceed 128 slides');
    const slideIndex = template.slides.length + 1;
    const target = template.slides[validated.templateSlide - 1];
    const entryMap = new Map(entries.map(entry => [entry.name.toLowerCase(), entry]));
    const usedParts = new Set(entryMap.keys());
    const newSlidePart = allocateSlidePart(slideIndex, usedParts);
    const changed = new Map();
    const added = new Map();
    const addedSources = new Map();
    const budget = { tokens: 0 };
    const xml = (part) => {
        const entry = entryMap.get(part.toLowerCase());
        if (!entry)
            instantiationFail('missing-part', `required PPTX part is missing: ${part}`);
        let text;
        try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(entry.data);
        }
        catch {
            instantiationFail('invalid-xml', `PPTX part is not valid UTF-8: ${part}`);
        }
        return { text, tags: parseXml(text, part, budget, 2000000) };
    };
    try {
        const presentationEntry = entryMap.get(PRESENTATION);
        const presentation = xml(PRESENTATION);
        const presentationRelsPart = relationshipPart(PRESENTATION);
        const presentationRelsXml = xml(presentationRelsPart);
        const presentationRels = parseRelationships(presentationRelsXml.tags, PRESENTATION);
        const relationIds = new Set(presentationRels.map(relation => relation.id));
        const baseRelationId = `rIdDshSlide${slideIndex}`;
        let newRelationId = baseRelationId;
        let relationSuffix = 2;
        while (relationIds.has(newRelationId))
            newRelationId = `${baseRelationId}_${relationSuffix++}`;
        let maxSlideId = 255;
        for (const tag of presentation.tags) {
            if (tag.closing || tag.local !== 'sldid')
                continue;
            const value = tag.attrs.get('id');
            if (!value || !/^\d+$/.test(value) || Number(value) < 256 || Number(value) > 2147483647) {
                instantiationFail('invalid-presentation', 'PPTX slide identity is outside its valid range');
            }
            maxSlideId = Math.max(maxSlideId, Number(value));
        }
        if (maxSlideId >= 2147483647)
            instantiationFail('output-limit', 'PPTX slide identity space is exhausted');
        const newSlideId = maxSlideId + 1;
        const mapping = new Map([[target.part, newSlidePart]]);
        const queue = [[target.part, newSlidePart]];
        addedSources.set(newSlidePart, target.part);
        const clonePart = (source) => {
            const existing = mapping.get(source);
            if (existing)
                return existing;
            const sourceEntry = entryMap.get(source);
            if (!sourceEntry)
                instantiationFail('missing-part', `PPTX relationship target is missing: ${source}`);
            if (added.size >= 256)
                instantiationFail('output-limit', 'PPTX cloned relationship graph exceeds 256 parts');
            const destination = allocateClonePart(sourceEntry.name, slideIndex, usedParts);
            mapping.set(source, destination);
            added.set(destination, sourceEntry.data);
            addedSources.set(destination, source);
            queue.push([source, destination]);
            return destination;
        };
        for (let cursor = 0; cursor < queue.length; cursor++) {
            const [sourceOwner, destinationOwner] = queue[cursor];
            const sourceRelsPart = relationshipPart(sourceOwner);
            const sourceRelsEntry = entryMap.get(sourceRelsPart);
            if (!sourceRelsEntry)
                continue;
            const sourceRelsXml = xml(sourceRelsPart);
            const relations = parseRelationships(sourceRelsXml.tags, sourceOwner);
            const rendered = relations.map(relation => {
                const shared = ['slidelayout', 'slidemaster', 'notesmaster', 'theme'].includes(relation.suffix);
                const destination = shared ? entryMap.get(relation.target).name : clonePart(relation.target);
                return relationshipXml(relation, destinationOwner, destination);
            });
            if (rendered.length > 0) {
                const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rendered.join('')}</Relationships>`;
                added.set(relationshipPart(destinationOwner), Buffer.from(rels, 'utf8'));
            }
        }
        let newSlideXml = entryMap.get(target.part).data.toString('utf8');
        if (validated.slideName !== undefined)
            newSlideXml = setSlideName(newSlideXml, validated.slideName);
        added.set(newSlidePart, Buffer.from(newSlideXml, 'utf8'));
        const firstSlideTag = presentation.tags.find(tag => !tag.closing && tag.local === 'sldid');
        const relationshipPrefix = firstSlideTag
            ? /<[^>]*\s([A-Za-z_][\w.-]*:)?id\s*=/i.exec(presentation.text)?.[1] ?? 'r:'
            : 'r:';
        const listMatch = /<([A-Za-z_][\w.-]*:)?sldIdLst\b[^>]*>[\s\S]*?<\/\1sldIdLst\s*>/i.exec(presentation.text);
        if (!listMatch)
            instantiationFail('invalid-presentation', 'PPTX slide identity list is missing');
        const listPrefix = listMatch[1] ?? '';
        const newSlideIdXml = `${listMatch[0].slice(0, -`</${listPrefix}sldIdLst>`.length)}\n    <${listPrefix}sldId id="${newSlideId}" ${relationshipPrefix}id="${newRelationId}"/>\n  </${listPrefix}sldIdLst>`;
        const presentationAfter = presentation.text.replace(listMatch[0], newSlideIdXml);
        changed.set(PRESENTATION, Buffer.from(presentationAfter, 'utf8'));
        const newPresentationRelation = `<Relationship Id="${escapeXmlAttribute(newRelationId)}" Type="${REL}/slide" Target="${escapeXmlAttribute(relativePartTarget(PRESENTATION, newSlidePart))}"/>`;
        const presentationRelsAfter = appendBeforeClose(presentationRelsXml.text, 'Relationships', newPresentationRelation);
        changed.set(presentationRelsPart, Buffer.from(presentationRelsAfter, 'utf8'));
        const contentTypesEntry = entryMap.get('[content_types].xml');
        const contentTypes = xml('[content_types].xml');
        const maps = contentTypeMaps(contentTypes.tags);
        const newOverrides = new Map();
        newOverrides.set(newSlidePart, 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml');
        for (const [destination, source] of addedSources) {
            if (destination === newSlidePart || destination.endsWith('.rels'))
                continue;
            const contentType = contentTypeFor(source, maps);
            if (!contentType)
                instantiationFail('invalid-content-type', `PPTX cloned part has no content type: ${source}`);
            newOverrides.set(destination, contentType);
        }
        const overrideXml = [...newOverrides].sort((a, b) => a[0].localeCompare(b[0]))
            .map(([part, contentType]) => `<Override PartName="/${escapeXmlAttribute(part)}" ContentType="${escapeXmlAttribute(contentType)}"/>`).join('');
        const contentTypesAfter = appendBeforeClose(contentTypes.text, 'Types', overrideXml);
        changed.set('[content_types].xml', Buffer.from(contentTypesAfter, 'utf8'));
    }
    catch (error) {
        if (error instanceof PptxWorkedExampleInstantiationError)
            throw error;
        instantiationFail('invalid-package', error instanceof Error ? error.message : 'invalid PPTX relationship graph');
    }
    const existingOutput = entries.map(entry => ({ name: entry.name, data: changed.get(entry.name.toLowerCase()) ?? entry.data }));
    const addedOutput = [...added].map(([name, data]) => ({ name, data }));
    let output = zipStored([...existingOutput, ...addedOutput]);
    let replacementEvidence = [];
    if (validated.replacements.length > 0) {
        const instantiated = await instantiatePptxWorkedExample(output, {
            source: validated.source,
            replacements: validated.replacements.map(rule => ({ ...rule, slide: slideIndex })),
            maxOutputBytes: validated.maxOutputBytes,
        });
        output = instantiated.bytes;
        replacementEvidence = instantiated.replacements;
    }
    if (output.length > validated.maxOutputBytes)
        instantiationFail('output-limit', 'PPTX output exceeds maxOutputBytes');
    try {
        const verified = await extractPptxWorkedExampleTemplate(output, { source: validated.source, maxSelectedParts: 512 });
        if (verified.slides.length !== slideIndex || verified.slides.at(-1)?.part !== newSlidePart || verified.slides.at(-1)?.layoutPart !== target.layoutPart) {
            instantiationFail('invalid-output', 'PPTX output slide synthesis evidence is inconsistent');
        }
    }
    catch (error) {
        if (error instanceof PptxWorkedExampleInstantiationError)
            throw error;
        instantiationFail('invalid-output', error instanceof Error ? error.message : 'invalid PPTX output');
    }
    const finalEntries = openOfficePackage(output).entries();
    const originalByName = new Map(entries.map(entry => [entry.name.toLowerCase(), entry]));
    const changedParts = [];
    const addedParts = [];
    for (const entry of finalEntries) {
        const original = originalByName.get(entry.name.toLowerCase());
        if (!original) {
            addedParts.push({ part: entry.name, bytes: entry.data.length, sha256: createHash('sha256').update(entry.data).digest('hex') });
        }
        else if (!original.data.equals(entry.data)) {
            changedParts.push({
                part: entry.name.toLowerCase(),
                beforeBytes: original.data.length,
                afterBytes: entry.data.length,
                beforeSha256: createHash('sha256').update(original.data).digest('hex'),
                afterSha256: createHash('sha256').update(entry.data).digest('hex'),
            });
        }
    }
    changedParts.sort((a, b) => a.part < b.part ? -1 : a.part > b.part ? 1 : 0);
    const addedRank = (part) => part === newSlidePart ? 3 : part === relationshipPart(newSlidePart) ? 2 : part.endsWith('.rels') ? 1 : 0;
    addedParts.sort((a, b) => addedRank(a.part) - addedRank(b.part));
    const finalSlide = finalEntries.find(entry => entry.name.toLowerCase() === newSlidePart);
    const name = optionalName(parseXml(finalSlide.data.toString('utf8'), newSlidePart, { tokens: 0 }, 2000000));
    return {
        schemaVersion: 1,
        source: validated.source,
        bytes: output,
        package: {
            sourceSha256: createHash('sha256').update(snapshot).digest('hex'),
            sourceBytes: snapshot.length,
            sha256: createHash('sha256').update(output).digest('hex'),
            bytes: output.length,
            entryCount: finalEntries.length,
        },
        slide: {
            index: slideIndex,
            part: newSlidePart,
            templateSlide: validated.templateSlide,
            layoutPart: target.layoutPart,
            ...(name !== undefined ? { name } : {}),
        },
        replacements: replacementEvidence,
        changedParts,
        addedParts,
        unchangedPartCount: entries.length - changedParts.length,
    };
}
