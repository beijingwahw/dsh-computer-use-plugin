// Keep the native token and the original visual point out of action logs,
// prompts and replayable plans. Only the live perception can supply evidence.
const evidence = new WeakMap();
export function boundControl(snapshot) {
    return snapshot ? evidence.get(snapshot) : undefined;
}
export function sameControlToken(a, b, required = false) {
    if (a === undefined && b === undefined)
        return !required;
    return typeof a === 'string' && /^[0-9a-f]{64}$/.test(a) && a === b;
}
export function bindControl(snapshot, criterion, control, fresh, windowId, point, required, current, accepts) {
    if (!fresh || !sameControlToken(control.controlToken, fresh.controlToken, required))
        return false;
    const token = control.controlToken;
    if (!token)
        return !evidence.has(snapshot);
    if (!windowId || !current())
        return false;
    evidence.set(snapshot, { token, windowId, criterion, ...point, current, accepts });
    return true;
}
