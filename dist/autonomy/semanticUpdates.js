const text = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max ? value.trim() : null;
const exactText = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max ? value : null;
export function normalizeTaskSemanticUpdate(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return null;
    const raw = value;
    const id = text(raw.id, 128);
    const source = text(raw.source, 80);
    const goal = exactText(raw.goal, 2000);
    const body = text(raw.text, 4000);
    if (id === null || source === null || goal === null || body === null)
        return null;
    if (typeof raw.receivedAt !== 'number' || !Number.isSafeInteger(raw.receivedAt) || raw.receivedAt < 0)
        return null;
    if (raw.amendments !== undefined && !Array.isArray(raw.amendments))
        return null;
    if (raw.invalidate !== undefined && !Array.isArray(raw.invalidate))
        return null;
    const amendments = [];
    const indices = new Set();
    for (const item of (raw.amendments ?? [])) {
        if (item === null || typeof item !== 'object' || Array.isArray(item))
            return null;
        const a = item;
        const from = exactText(a.from, 2000);
        const to = text(a.to, 2000);
        if (!Number.isInteger(a.index) || a.index < 0 || from === null || to === null)
            return null;
        const index = a.index;
        if (indices.has(index))
            return null;
        indices.add(index);
        amendments.push({ index, from, to });
    }
    const invalidate = [];
    for (const index of (raw.invalidate ?? [])) {
        if (!Number.isInteger(index) || index < 0 || indices.has(index))
            return null;
        indices.add(index);
        invalidate.push(index);
    }
    if (amendments.length === 0 && invalidate.length === 0)
        return null;
    return {
        id, source, goal, text: body, receivedAt: raw.receivedAt,
        ...(amendments.length > 0 ? { amendments } : {}),
        ...(invalidate.length > 0 ? { invalidate } : {}),
    };
}
