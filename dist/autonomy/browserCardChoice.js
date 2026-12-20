export function validCardQuery(q) {
    return Object.keys(q).sort().join(',') === 'direction,op,submit' && q.op === 'cards' &&
        (q.direction === 'max' || q.direction === 'min') && typeof q.submit === 'string' && /^(submit|check|提交|核对)$/i.test(q.submit);
}
export function parseCardChoice(goal) {
    const en = /^(?:find and pick|select|pick) the card with the (greatest|largest|highest|smallest|least|lowest) number,? then (?:press|click) (submit|check|"(?:submit|check)")\.?$/i.exec(goal);
    const zh = /^(?:找出|选择|选出)数字(最大|最小)的卡片[，,]?然后点击(提交|核对|「(?:提交|核对)」)。?$/.exec(goal);
    const m = en ?? zh;
    if (!m)
        return null;
    return { op: 'cards', direction: /^(greatest|largest|highest|最大)$/i.test(m[1]) ? 'max' : 'min', submit: m[2].replace(/["「」]/g, '') };
}
// The browser pins node identities. This reducer sees only geometric indices
// and the one currently legible value. A rejected transition ends the walk.
export function cardChoice(query, initial) {
    const count = initial.items.length;
    if (!validCardQuery(query) || count < 2 || count > 8 || initial.cards?.open !== -1 ||
        initial.buttons.length !== 1 || initial.buttons[0].name.toLowerCase() !== query.submit.toLowerCase())
        return null;
    const direction = query.direction;
    const rect = (r) => [r.x, r.y, r.w, r.h];
    const frame = (s) => JSON.stringify([s.width, s.height, s.scale, s.bg, rect(s.box), s.items.map(rect), s.buttons]);
    const anchor = frame(initial);
    let seen = 0, step = 0, winner = -1, best = 0, tied = false;
    let paint;
    let pending = null, closed = false;
    function next(s, digest) {
        if (closed)
            return null;
        closed = true;
        if (!s.cards || s.grid || frame(s) !== anchor)
            return null;
        const { open, value, ink } = s.cards;
        if (!pending) {
            if (open !== -1 || value !== undefined || ink !== undefined)
                return null;
        }
        else {
            if (open !== pending.index || !digest || value === undefined || !Number.isSafeInteger(value) || Math.abs(value) > 999 || !ink)
                return null;
            if (pending.stage === 'revisit') {
                if (open !== winner || value !== best || digest !== paint)
                    return null;
            }
            else {
                if (winner === -1 || (direction === 'max' ? value > best : value < best)) {
                    best = value;
                    winner = open;
                    paint = digest;
                    tied = false;
                }
                else if (value === best)
                    tied = true;
                seen++;
            }
        }
        if (seen === count && tied)
            return null;
        const stage = seen < count ? 'reveal' : open === winner ? 'submit' : 'revisit';
        const index = stage === 'reveal' ? seen : stage === 'revisit' ? winner : count;
        closed = stage === 'submit';
        return pending = Object.freeze({ stage, index, seen, count, step: step++ });
    }
    return { next };
}
