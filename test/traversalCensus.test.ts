import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPT = join(process.cwd(), 'scripts', 'traversal_census.mjs');

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-traversal-'));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'test'));
  copyFileSync(SCRIPT, join(root, 'scripts', 'traversal_census.mjs'));
  writeFileSync(join(root, '.gitignore'), 'src/ignored.ts\n');
  writeFileSync(join(root, 'src', 'tracked.ts'), 'export const tracked = true;\n');
  writeFileSync(join(root, 'src', 'untracked.ts'), 'export const untracked = true;\n');
  writeFileSync(join(root, 'src', 'ignored.ts'), 'export const ignored = true;\n');
  writeFileSync(join(root, 'src', 'deleted.ts'), 'export const deleted = true;\n');
  writeFileSync(join(root, 'test', 'new.test.ts'), 'export {};\n');
  const registry = {
    meta: { note: 'fixture' },
    entries: [
      { path: 'scripts/traversal_census.mjs', verdict: 'clean' },
      { path: 'src/tracked.ts', verdict: 'clean' },
      { path: 'src/deleted.ts', verdict: 'clean' },
    ],
  };
  writeFileSync(join(root, 'scripts', 'traversal-census.registry.json'), JSON.stringify(registry));
  assert.equal(spawnSync('git', ['init', '--quiet'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['add', 'src/tracked.ts', 'src/deleted.ts'], { cwd: root }).status, 0);
  unlinkSync(join(root, 'src', 'deleted.ts'));
  return root;
}

function run(root: string, mode: '--check' | '--register-tests') {
  return spawnSync(process.execPath, [join(root, 'scripts', 'traversal_census.mjs'), mode], {
    cwd: root,
    encoding: 'utf8',
  });
}

test('遍历普查发现未暂存文件、忽略 ignored 文件并拒绝工作树已删除文件', () => {
  const root = fixture();
  try {
    const result = run(root, '--check');
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.status, 1, output);
    assert.match(output, /\[missing\] src\/untracked\.ts/);
    assert.match(output, /\[ghost\] src\/deleted\.ts/);
    assert.doesNotMatch(output, /src\/ignored\.ts/);
    assert.match(output, /\[missing\] test\/new\.test\.ts/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('批量登记测试面时包含未暂存测试文件', () => {
  const root = fixture();
  try {
    const result = run(root, '--register-tests');
    assert.equal(result.status, 0, result.stderr);
    const registry = JSON.parse(readFileSync(join(root, 'scripts', 'traversal-census.registry.json'), 'utf8'));
    assert.equal(registry.entries.some((entry: { path: string }) => entry.path === 'test/new.test.ts'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Git 扫描失败时遍历执法 fail-closed', () => {
  const root = fixture();
  try {
    rmSync(join(root, '.git'), { recursive: true, force: true });
    const result = run(root, '--check');
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /git ls-files failed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
