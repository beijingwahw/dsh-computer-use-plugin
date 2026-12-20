import { extractQuotedSpans } from '../intentGrammar.js';
import { aligned } from './clickPosition.js';
import { captionKey, usable } from './ocrCaption.js';
import { missing, roles } from './namedTarget.js';
// Count matching controls before filtering disabled ones. Snapshot order is
// arbitrary. Only one non-overlapping row/column establishes a reading order.
export function orderedControl(elements, instruction) {
    if (!/(?:\b(?:first|second|third|fourth|fifth|last|middle)\b|从[上下左右]往|中间那个)/i.test(instruction))
        return null;
    const spans = extractQuotedSpans(instruction);
    if (spans.length !== 1)
        return /^(?:从[上下左右]往|三个.*中间那个)/.test(instruction) ? missing : null;
    const [span] = spans;
    const name = captionKey(span.content);
    const before = captionKey(instruction.slice(0, span.range.start));
    const after = captionKey(instruction.slice(span.range.end)).replace(/[.!。！]$/, '');
    const en = /^click (?:on )?(?:the )?(first|second|third|fourth|fifth|last)(?: matching)?$/.exec(before);
    const zh = /^从([左右上下])往([左右上下])(?:点击|点)第([一二三四五])个$/.exec(before);
    let position, role, vertical = false, reverse = false;
    const middle = /^click (?:the )?middle of (?:the )?three (buttons|links|tabs) (?:marked|labeled|labelled|named)$/.exec(before);
    const midZh = before === '三个' && /里只点中间那个$/.test(after);
    if (en) {
        const suffix = /^(button|link|tab|checkbox|radio button)(?: from (?:the )?(left|right|top|bottom)|,? (?:reading )?from (top to bottom|left to right))$/.exec(after);
        if (!suffix)
            return missing;
        role = roles.get(suffix[1]);
        vertical = /^(top|bottom)/.test(suffix[2] || suffix[3]);
        reverse = /^(right|bottom)$/.test(suffix[2]);
        position = ['first', 'second', 'third', 'fourth', 'fifth', 'last'].indexOf(en[1]);
        if (position === 5) {
            position = 0;
            reverse = !reverse;
        }
    }
    else if (zh) {
        if (!/^(左右|右左|上下|下上)$/.test(zh[1] + zh[2]))
            return missing;
        const suffix = /^(按钮|链接|选项卡|复选框|单选按钮)(?:,不够([一二三四五])个就停)?$/.exec(after);
        if (!suffix || (suffix[2] && suffix[2] !== zh[3]))
            return missing;
        role = roles.get(suffix[1]);
        vertical = /[上下]/.test(zh[1]);
        reverse = /[右下]/.test(zh[1]);
        position = '一二三四五'.indexOf(zh[3]);
    }
    else if ((middle && !after) || midZh) {
        role = roles.get(middle ? middle[1].slice(0, -1) : after.replace(/里只点中间那个$/, ''));
        position = 1;
    }
    else
        return /^(?:从[上下左右]往|三个.*中间那个)/.test(instruction) ? missing : null;
    if (!role || !name)
        return missing;
    const controls = [];
    for (const [index, element] of elements.entries()) {
        if (typeof element.label !== 'string' || captionKey(element.label) !== name)
            continue;
        if (element.role === 'unknown')
            return missing;
        if (element.role !== role)
            continue;
        if (!usable(element) || controls.length >= 64)
            return missing;
        controls.push({ index, element });
    }
    if (controls.length <= position)
        return missing;
    if (middle || midZh) {
        if (controls.length !== 3)
            return missing;
        vertical = controls.every(({ element }, i) => !i || aligned(controls[0].element, element, 'column'));
    }
    const axis = vertical ? 'y' : 'x';
    controls.sort((a, b) => a.element.center[axis] - b.element.center[axis]);
    for (const [i, current] of controls.entries()) {
        for (let j = 0; j < i; ++j) {
            if (!aligned(controls[j].element, current.element, vertical ? 'above' : 'left'))
                return missing;
        }
    }
    const target = controls[reverse ? controls.length - 1 - position : position];
    return target.element.interactive === true ? target : missing;
}
