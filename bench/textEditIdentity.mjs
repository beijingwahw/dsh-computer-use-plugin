// The preflight writer, application probe and archive share one byte format.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const textEditBundles = Object.freeze(['/System/Applications/TextEdit.app', '/Applications/TextEdit.app']);
export const textEditScope = 'real macOS TextEdit application input and readback gate';
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const preflightBytes = report => JSON.stringify(report, null, 2) + '\n';
export const textEditFields = Object.freeze([
  'status', 'mode', 'inputGateExecuted', 'latencyMs', 'appDigest', 'phaseLatency',
  'documentCountBefore', 'documentCountDuring', 'documentCountAfter', 'unsavedDocumentClosed',
  'observedTextDigest', 'expectedTextDigest', 'checks',
]);

export function readPreflightSnapshot(file) {
  const bytes = readFileSync(file);
  const report = JSON.parse(bytes.toString('utf8'));
  if (!bytes.equals(Buffer.from(preflightBytes(report)))) throw new Error('noncanonical preflight bytes');
  return { report, digest: sha256(bytes) };
}
