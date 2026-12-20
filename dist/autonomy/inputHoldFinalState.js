function fail(message) {
    throw new Error(message);
}
export function isInputHoldCheckKind(kind) {
    return kind === 'inputHoldsEmpty';
}
export function parseInputHoldCheck(value, where) {
    if (value.kind !== 'inputHoldsEmpty')
        fail(`${where} has an unknown input-hold check kind`);
    if (Object.keys(value).some(key => key !== 'kind' && key !== 'surface')) {
        fail(`${where} does not support additional fields`);
    }
    if (value.surface !== undefined && value.surface !== 'host:0') {
        fail(`${where}.surface must be host:0`);
    }
    return { kind: 'inputHoldsEmpty', ...(value.surface === 'host:0' ? { surface: 'host:0' } : {}) };
}
export function createInputHoldStateSession(deps = {}, requestSurface) {
    return {
        async evaluate(check) {
            const surface = check.surface ?? 'host:0';
            if (requestSurface !== undefined && requestSurface !== null && requestSurface !== '' && requestSurface !== surface) {
                fail(`inputHoldsEmpty requires ${surface} surface`);
            }
            const getInputHolds = deps.getInputHolds;
            if (typeof getInputHolds !== 'function')
                fail('input hold observation unavailable');
            let active;
            try {
                active = await getInputHolds();
            }
            catch {
                fail('input hold observation failed');
            }
            if (!Array.isArray(active))
                fail('input hold observation returned malformed state');
            if (active.length > 0) {
                return { pass: false, evidence: `inputHoldsEmpty failed: ${active.length} active input lease(s)` };
            }
            return { pass: true, evidence: 'inputHoldsEmpty passed: no active input leases' };
        },
    };
}
