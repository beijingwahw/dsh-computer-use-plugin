const events = new Set(['mousedown', 'pointerdown', 'pointerup', 'mouseup', 'pointercancel',
    'gotpointercapture', 'lostpointercapture', 'dragstart', 'drop']);
const hover = new Set(['mouseover', 'mouseenter', 'mousemove', 'pointermove', 'pointerenter', 'pointerover']);
export async function pinPressPath(p, strict = 2, touch = false, placement, terminal) {
    const size = await p.depth();
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 3 || size > (strict > 2 ? 44 : terminal ? 12 : 11) || !Number.isInteger(strict) || strict < (placement ? 1 : 2) || strict >= size)
        throw Error('Invalid event path');
    const read = async (index, dragging = false) => {
        const global = index === size;
        const { id, objectId } = global ? { id: 0, objectId: await p.window() } : await p.node(index);
        if (!objectId || (!global && (!Number.isSafeInteger(id) || id <= 0)))
            throw Error('Invalid event target');
        const raw = await p.listeners(objectId);
        if (!Array.isArray(raw) || raw.length > 64)
            throw Error('Missing event path evidence');
        const observers = [], temporary = new Set(), drawing = new Set();
        for (const l of raw) {
            if (!l || typeof l.type !== 'string')
                throw Error('Malformed listener');
            const contact = touch && /^(touch|pointer|contextmenu|auxclick|dblclick|drag|mouseout|mouseleave|focus|blur)/.test(l.type);
            if (!((placement || terminal) && l.type === 'selectstart') && !contact && !events.has(l.type) && !hover.has(l.type) && l.type !== 'click')
                continue;
            // Board and enclosing panel may never delegate activation. Other
            // ancestors may observe clicks but no press, release or hover changes.
            const leaf = !!terminal && index === 0;
            const activation = leaf && l.type === 'click' && l.useCapture === false && l.once === false;
            const release = (terminal === 'widget' || placement === 'inside') && index === size - 1 && l.type === 'mouseup' && l.useCapture === false && l.once === false;
            // Only the active drag can add these transient bubble handlers.
            // Pin their identities until release, then require the original set.
            const extra = !!placement && dragging && l.useCapture === false && l.once === false && (placement === 'inside' ? index === size - 1 && l.backendNodeId === id && l.type === 'mousemove' :
                global && ['mousemove', 'mouseup', 'touchmove', 'dragstart', 'selectstart'].includes(l.type));
            // Some isolated drawing surfaces install one persistent mouse move/up
            // pair on window. Pin both identities. A compatibility mouseup still
            // has to preserve the exact drawing before click can be accepted.
            const stroke = terminal === 'drawing' && global && l.useCapture === false && l.once === false &&
                (l.type === 'mousemove' || l.type === 'mouseup');
            if (stroke) {
                if (drawing.has(l.type))
                    throw Error('Multiple drawing observers');
                drawing.add(l.type);
            }
            else if (extra) {
                if (temporary.has(l.type))
                    throw Error('Repeated drag handler');
                temporary.add(l.type);
            }
            else if (!global && (l.backendNodeId !== id || !activation && !release && (index < strict || l.type !== 'click')) ||
                global && (l.useCapture !== true || l.once !== false))
                throw Error('Ambiguous event path');
            const handler = l.handler?.objectId;
            if (typeof handler !== 'string' || !handler || handler.length > 512 ||
                [l.useCapture, l.once, l.passive].some(v => typeof v !== 'boolean'))
                throw Error('Unknown event observer');
            observers.push({ extra, key: JSON.stringify([l.type, l.useCapture, l.once, l.passive]), handler });
        }
        if (drawing.size === 1)
            throw Error('Incomplete drawing path');
        if (terminal && index === 0 && observers.length !== 1)
            throw Error('Expected one terminal click handler');
        return { id, observers };
    };
    const path = await Promise.all(Array.from({ length: size + 1 }, (_, i) => read(i)));
    if (new Set(path.map(n => n.id)).size !== path.length)
        throw Error('Repeated event target');
    let held;
    return async (dragging = false) => {
        if (await p.depth() !== size)
            return false;
        const nextPath = await Promise.all(path.map((_, i) => read(i, dragging))).catch(() => null);
        if (!nextPath)
            return false;
        const reference = dragging && held ? held : path;
        const result = await Promise.allSettled(reference.map(async (prev, i) => {
            const current = nextPath[i];
            const next = dragging && !held ? { ...current, observers: current.observers.filter(o => !o.extra) } : current;
            if (prev.id !== next.id || prev.observers.length !== next.observers.length)
                return false;
            for (const [j, a] of prev.observers.entries()) {
                const b = next.observers[j];
                if (a.key !== b.key || !await p.same(a.handler, b.handler))
                    return false;
            }
            return true;
        }));
        if (!result.every(r => r.status === 'fulfilled' && r.value))
            return false;
        held = dragging ? nextPath : undefined;
        return true;
    };
}
