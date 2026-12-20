import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { InterfaceRepository, mergeInterfaceRepositoryDescriptors } = require('../dist/autonomy/interfaceRepository.js');

function definition(overrides: Record<string, unknown> = {}) {
  return {
    id: 'web-choice',
    version: 1,
    kind: 'web-dom',
    supportedKinds: ['click'],
    cost: 0.2,
    reliability: 0.95,
    sideEffect: true,
    verifiable: true,
    reason: 'trusted browser choice driver',
    provenance: ['dist-coverage'],
    ...overrides,
  };
}

test('dist interface repository: published versions register, resolve, activate, and roll back', () => {
  const repo = new InterfaceRepository();
  const first = repo.register(definition());
  assert.match(first.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(repo.resolve('web-choice'), first);
  const second = repo.register(definition({ version: 2, cost: 0.1 }));
  assert.equal(second.version, 2);
  assert.equal(repo.activate('web-choice', 1).version, 1);
  assert.equal(repo.rollback('web-choice', 2).version, 2);
  assert.deepEqual(repo.history('web-choice').map((item: any) => item.version), [1, 2]);
  assert.deepEqual(repo.snapshot(), { revision: 4, interfaces: 1, versions: 2, active: [second] });
});

test('dist interface repository: immutable copies, deterministic ordering, and fail-closed bounds', () => {
  const repo = new InterfaceRepository();
  const first = repo.register(definition({ id: 'zeta', supportedKinds: ['type', 'click'], provenance: ['z', 'a'] }))!;
  repo.register(definition({ id: 'alpha' }));
  first.supportedKinds.push('drag');
  assert.deepEqual(repo.resolve('zeta')!.supportedKinds, ['click', 'type']);
  assert.deepEqual(repo.list().map((item: any) => item.id), ['alpha', 'zeta']);
  assert.equal(repo.register(definition({ id: 'bad id' })), null);
  assert.equal(repo.register(definition({ id: 'zeta', version: 3 })), null);
  assert.ok(repo.lastError());
});

test('dist interface repository: descriptor merging preserves runtime availability and fails soft', () => {
  const repo = new InterfaceRepository();
  repo.register(definition({ version: 1, cost: 0.2 }));
  repo.register(definition({ version: 2, cost: 0, reliability: 1 }));
  const base = [{
    kind: 'web-dom', available: false, supportedKinds: ['click'], cost: 0.2,
    reliability: 0.95, sideEffect: true, verifiable: true, reason: 'driver absent',
  }];
  const merged = mergeInterfaceRepositoryDescriptors(base, repo.list());
  assert.equal(merged[0].available, false);
  assert.equal(merged[0].cost, 0);
  assert.equal(merged[0].reliability, 1);
  assert.match(merged[0].reason, /trusted browser choice driver/);
  assert.deepEqual(mergeInterfaceRepositoryDescriptors(base, null), base);
});

