const MAX_ENV_NAME_CHARS = 255;
const MAX_ENV_VALUE_CHARS = 32767;
const MAX_ENV_MATCH_CHARS = 4096;
const UNSUPPORTED_FIELDS = ['containsRegex', 'headBytes', 'minBytes', 'maxBytes', 'sha256'];
function fail(message) {
    throw new Error(message);
}
export function isEnvStateCheckKind(kind) {
    return kind === 'envVar';
}
export function parseEnvStateCheck(value, where) {
    const name = value.name;
    if (typeof name !== 'string' || name.trim() !== name || name.length === 0 || name.length > MAX_ENV_NAME_CHARS ||
        /[\u0000-\u001f\u007f=]/.test(name)) {
        fail(`${where}.name must be a trimmed environment variable name of 1-${MAX_ENV_NAME_CHARS} characters without controls or =`);
    }
    if (value.holdMs !== undefined)
        fail(`${where}.holdMs is unsupported`);
    if (value.exists !== undefined)
        fail(`${where}.exists is unsupported; undefined envVar values fail`);
    for (const field of UNSUPPORTED_FIELDS) {
        if (value[field] !== undefined)
            fail(`${where} does not support ${field}`);
    }
    const parsed = { kind: 'envVar', name };
    if (value.equals !== undefined) {
        if (typeof value.equals !== 'string' || value.equals.length > MAX_ENV_MATCH_CHARS || value.equals.includes('\0')) {
            fail(`${where}.equals must contain at most ${MAX_ENV_MATCH_CHARS} characters without NUL`);
        }
        parsed.equals = value.equals;
    }
    if (value.contains !== undefined) {
        if (typeof value.contains !== 'string' || value.contains.length === 0 || value.contains.length > MAX_ENV_MATCH_CHARS ||
            value.contains.includes('\0')) {
            fail(`${where}.contains must contain 1-${MAX_ENV_MATCH_CHARS} characters without NUL`);
        }
        parsed.contains = value.contains;
    }
    return parsed;
}
export function createEnvStateSession(deps = {}) {
    const readEnv = deps.readEnv ?? ((name) => process.env[name]);
    const snapshots = new Map();
    return {
        async evaluate(check) {
            let snapshot = snapshots.get(check.name);
            if (snapshot === undefined) {
                snapshot = (async () => {
                    let value;
                    try {
                        value = await readEnv(check.name);
                    }
                    catch {
                        fail('environment variable observation failed');
                    }
                    if (value !== undefined && typeof value !== 'string') {
                        fail('environment variable observation returned a non-string value');
                    }
                    if (value !== undefined && (value.length > MAX_ENV_VALUE_CHARS || value.includes('\0'))) {
                        fail(`environment variable value must contain at most ${MAX_ENV_VALUE_CHARS} characters without NUL`);
                    }
                    return value;
                })();
                snapshots.set(check.name, snapshot);
            }
            const value = await snapshot;
            if (value === undefined)
                return { pass: false, evidence: `envVar failed: ${check.name} is undefined` };
            const observations = [];
            let pass = true;
            if (check.equals !== undefined) {
                const matched = value === check.equals;
                pass = pass && matched;
                observations.push(`equals=${matched ? 'matched' : 'missed'}`);
            }
            if (check.contains !== undefined) {
                const matched = value.toLowerCase().includes(check.contains.toLowerCase());
                pass = pass && matched;
                observations.push(`contains=${matched ? 'matched' : 'missed'}`);
            }
            return {
                pass,
                evidence: `envVar ${pass ? 'passed' : 'failed'}: ${check.name}${observations.length === 0 ? '' : ` ${observations.join(' ')}`}`,
            };
        },
    };
}
