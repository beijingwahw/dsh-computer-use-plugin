import { join, resolve } from 'node:path';
import { DEFAULT_ROOT } from '../../scripts/verify_current_evidence_set.mjs';

// One immutable location per worker. A missing artifact in a staged batch
// must fail the read, never fall back to an older report in the repository.
export const evidenceRoot = resolve(process.env.DSH_TEST_EVIDENCE_ROOT ?? DEFAULT_ROOT);
export const evidencePath = (...segments: string[]) => join(evidenceRoot, ...segments);

const linux = (file: string) => evidencePath('cross-platform-real-apps', 'linux', file);
export const linuxEvidence = Object.freeze({
  cross: linux('report.json'),
  matrix: linux('editor-matrix.json'),
  editorRepeats: linux('editor-current-repeats.jsonl'),
  restart: linux('restart.json'),
  long: linux('long-horizon.json'),
  repeats: linux('long-horizon-repeats.jsonl'),
});

export const windowsEvidence = Object.freeze({
  input: evidencePath('real-app-input-gate-e2e', 'probe.json'),
  cross: evidencePath('cross-platform-real-apps', 'report.json'),
  restart: evidencePath('taint-persistence-restart', 'report.json'),
  long: evidencePath('long-horizon-recovery-chain', 'report.json'),
  repeats: evidencePath('long-horizon-recovery-chain', 'long-horizon-repeats.jsonl'),
});
