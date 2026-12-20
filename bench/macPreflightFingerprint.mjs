#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PATHS = Object.freeze(['bench/macPreflightFingerprint.mjs', 'bench/textEditIdentity.mjs',
  'bench/probe-macos-preflight.mjs', 'scripts/verify_macos_preflight_report.mjs']);
export function macPreflightCodeSha256(root = ROOT) {
  const hash = createHash('sha256');
  for (const relative of PATHS) {
    const pathBytes = Buffer.from(relative, 'utf8');
    const content = readFileSync(join(root, relative));
    hash.update(Buffer.from(String(pathBytes.length), 'utf8')).update(Buffer.from([0])).update(pathBytes);
    hash.update(Buffer.from(String(content.length), 'utf8')).update(Buffer.from([0])).update(content);
  }
  return hash.digest('hex');
}
