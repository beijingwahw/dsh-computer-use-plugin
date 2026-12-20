// These one-shot migration programs used to rewrite production files on import.
// Keep the obsolete entry points out of source and package commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const commands = Object.values(JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).scripts);

for (const name of ['_patch_L.py', '_patch_M.py', '_patch_k4to8.py']) {
  test(`PAN-89: retired rewrite script ${name} cannot run from source or npm`, () => {
    assert.equal(existsSync(new URL('../scripts/' + name, import.meta.url)), false);
    assert.ok(commands.every(command => typeof command === 'string' && !command.includes(name)));
  });
}
