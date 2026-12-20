// Weak-environment classification for real desktop probes.
// This module is deliberately side-effect free. The probe supplies observed
// facts, and this function records what is missing without guessing readiness.

export const WEAK_ENVIRONMENT_SCHEMA = 1;

const requirements = {
  win32: ['graphicalSession', 'textEditorPresent', 'browserPresent', 'tempWritable', 'processControl'],
  linux: ['graphicalSession', 'textEditorPresent', 'browserPresent', 'privateDisplayReady', 'tempWritable', 'processControl'],
  darwin: ['graphicalSession', 'textEditorPresent', 'automationReady', 'tempWritable', 'processControl'],
};

export function classifyWeakEnvironment(facts = {}) {
  const platform = typeof facts.platform === 'string' ? facts.platform : 'unknown';
  const required = requirements[platform] ?? ['graphicalSession', 'tempWritable', 'processControl'];
  const missing = required.filter(key => facts[key] !== true);
  const degradations = [];
  if (facts.isolatedProfile !== true) degradations.push('isolated-profile-unconfirmed');
  if (facts.userProfileUntouched !== true) degradations.push('user-profile-boundary-unconfirmed');
  if (facts.networkDisabled !== true) degradations.push('network-boundary-unconfirmed');
  const status = missing.length > 0 ? 'BLOCKED' : degradations.length > 0 ? 'DEGRADED' : 'READY';
  return {
    schema: WEAK_ENVIRONMENT_SCHEMA,
    status,
    required,
    missing,
    degradations,
    facts: Object.fromEntries(Object.entries(facts).filter(([key, value]) =>
      key !== 'platform' && typeof value === 'boolean').sort(([a], [b]) => a.localeCompare(b))),
  };
}

