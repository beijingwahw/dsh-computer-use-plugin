// Build in a new directory. The development dist tree and previous releases stay untouched.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compactGraph, sha } from './compact_graph.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const npm = process.env.npm_execpath;
assert.ok(npm, 'Run via npm run pack:compact');
const invoke = (args, cwd) => JSON.parse(execFileSync(process.execPath,
  [npm, 'pack', '--ignore-scripts', '--silent', '--json', ...args], {cwd, encoding:'utf8', windowsHide:true}))[0];

mkdirSync('tmp', {recursive:true});
const folder = mkdtempSync(resolve('tmp/compact-release-'));
const project = join(folder, 'package');
const out = join(project, 'dist');
const {manifest, outputs} = await compactGraph(out);
for (const file of outputs) {
  mkdirSync(dirname(file.path), {recursive:true});
  writeFileSync(file.path, file.contents, {flag:'wx'});
}
writeFileSync(join(out, '.manifest.json'), JSON.stringify(manifest,null,2)+'\n', {flag:'wx'});
const original = invoke(['--dry-run'], root);
for (const {path} of original.files) {
  if (path.startsWith('dist/')) continue;
  assert.ok(!path.includes('..') && !path.includes('\\') && !path.startsWith('/'));
  mkdirSync(dirname(join(project, path)), {recursive:true});
  copyFileSync(path, join(project,path));
}
const result = invoke(['--pack-destination', folder], project);
const archive = join(folder, result.filename);
execFileSync(process.env.PYTHON || 'python',
  ['scripts/verify_package.py', archive, '--compact-root', project], {stdio:'inherit',windowsHide:true});
execFileSync(process.execPath,['scripts/compact_smoke.mjs',project],{stdio:'inherit',windowsHide:true});
console.log(JSON.stringify({archive,sha256:sha(readFileSync(archive)),moduleCount:manifest.moduleCount,
  startup:manifest.compact.startup.length,sourceCount:manifest.compact.sourceCount,contentDigest:manifest.contentDigest}));
