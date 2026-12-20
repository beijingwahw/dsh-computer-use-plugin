import { captionKey as key } from './ocrCaption.js';
import { missing, named, relative } from './namedTarget.js';
export function normalizeRequest(instruction) {
    return instruction.normalize('NFKC').trim().replace(/^(?:please\s+|请\s*)/i, '')
        .replace(/^(?:只|仅)?(?:点击|点一下|点按|点开|点(?=最|左|右|上|下|名称|文字|完整|菜单|页面上写着|["「“]))/, '点击')
        .replace(/^(?:仅|只)在菜单[里中]点(?:击)?(?:名称为|名为)?(?=["「“])/, '点击菜单项');
}
// A label can contain punctuation and digits. Only remove a complete,
// recognised wrapper and never a trailing verb or a scope restriction.
export function describedClick(elements, request) {
    const text = key(request).replace(/[.!。！]$/, '');
    if (/["「『“‘\x60]|(?:^|\s)'/.test(text))
        return null;
    // SELECT/CHOOSE also names a visible control when its surface is explicit.
    // Keep this before the host file-selection route. Paths, extensions and
    // upload/file nouns are classified by criteriaEval and never reach here.
    const surface = /^(?:select|choose|pick) (?:the )?(.+?) (?:in|from|on) (?:the )?(?:font chooser|playlist|list|menu|menu item|dialog|panel|page|sheet|tab|dropdown|drop-down)(?: for .+)?$/i.exec(text);
    if (surface)
        return named(elements, surface[1].trim(), { literal: true });
    const onRow = /^click (?:the )?(.+?) (button|link|checkbox) (?:in|on) the row (?:for|named|labelled|labeled) (.+)$/.exec(text);
    if (onRow)
        return relative(elements, onRow[3], onRow[1], 'row', onRow[2]);
    const field = /^click (?:in|inside) (?:the )?(.+?) (?:text |input )?field(?: so i can type)?$/.exec(text);
    if (field)
        return named(elements, field[1], { role: 'input', literal: true });
    const label = /^click (?:on )?(?:the )?(?:where it says|text reading|words reading) (.+)$/.exec(text);
    if (label)
        return named(elements, label[1], { literal: true });
    const link = /^click (?:on )?(?:the )?link to (?:the )?(.+)$/.exec(text);
    if (link)
        return named(elements, link[1], { role: 'link', literal: true });
    const inList = /^(?:click|choose|select|pick) (?:the )?(.+?) in the (?:[\p{L}\d -]+ )?list$/u.exec(text);
    const status = /^(?:choose|select|mark) (.+?) as (?:the |an? )?[\p{L}\d '-]+$/u.exec(text);
    if (inList || status) {
        const name = (inList ?? status)[1];
        if (/\b(?:and|or|then|not|except|left|right|above|below|button|link|icon|checkbox|menu|field|tab)\b/.test(text))
            return missing;
        return named(elements, name, { literal: true });
    }
    return null;
}
