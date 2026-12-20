import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InterfaceRepository,
  type InterfaceDefinitionInput,
} from '../src/autonomy/interfaceRepository.ts';

function definition(overrides: Partial<InterfaceDefinitionInput> = {}): InterfaceDefinitionInput {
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
    provenance: ['frontier-router'],
    ...overrides,
  };
}

test('interface repository: registration resolves deterministic immutable versions', () => {
  const repo = new InterfaceRepository();
  const first = repo.register(definition());
  assert.ok(first);
  assert.match(first.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(repo.resolve('web-choice'), first);
  assert.deepEqual(repo.list(), [first]);
  assert.deepEqual(repo.snapshot(), { revision: 1, interfaces: 1, versions: 1, active: [first] });
  assert.equal(repo.lastError(), null);
});

test('interface repository: callers cannot mutate stored versions through inputs or outputs', () => {
  const repo = new InterfaceRepository();
  const input = definition();
  const first = repo.register(input)!;
  input.supportedKinds.push('type');
  input.provenance.push('mutated');
  first.supportedKinds.push('drag');
  first.provenance.length = 0;
  const resolved = repo.resolve('web-choice')!;
  assert.deepEqual(resolved.supportedKinds, ['click']);
  assert.deepEqual(resolved.provenance, ['frontier-router']);
  const snapshot = repo.snapshot();
  snapshot.active[0]!.supportedKinds.push('scroll');
  assert.deepEqual(repo.resolve('web-choice')!.supportedKinds, ['click']);
});

test('interface repository: versions are sequential, idempotent, and conflict-safe', () => {
  const repo = new InterfaceRepository();
  const first = repo.register(definition())!;
  assert.deepEqual(repo.register(definition()), first);
  assert.equal(repo.snapshot().revision, 1);
  assert.equal(repo.register(definition({ reason: 'different' })), null);
  assert.match(repo.lastError() ?? '', /conflict/);
  assert.equal(repo.register(definition({ version: 3 })), null);
  assert.match(repo.lastError() ?? '', /sequential/);
  assert.equal(repo.register(definition({ id: 'new', version: 2 })), null);
  assert.match(repo.lastError() ?? '', /start at 1/);
  const second = repo.register(definition({ version: 2, cost: 0.1 }))!;
  assert.equal(second.version, 2);
  assert.deepEqual(repo.history('web-choice').map(item => item.version), [1, 2]);
});

test('interface repository: activation and rollback preserve history and revision semantics', () => {
  const repo = new InterfaceRepository();
  repo.register(definition());
  repo.register(definition({ version: 2, cost: 0.1 }));
  assert.equal(repo.resolve('web-choice')!.version, 2);
  assert.equal(repo.activate('web-choice', 1)!.version, 1);
  assert.equal(repo.snapshot().revision, 3);
  assert.equal(repo.activate('web-choice', 1)!.version, 1);
  assert.equal(repo.snapshot().revision, 3);
  assert.equal(repo.rollback('web-choice', 2)!.version, 2);
  assert.equal(repo.snapshot().revision, 4);
  assert.deepEqual(repo.history('web-choice').map(item => item.version), [1, 2]);
  assert.equal(repo.activate('web-choice', 99), null);
});

test('interface repository: per-interface and global capacities fail closed', () => {
  const repo = new InterfaceRepository();
  for (let version = 1; version <= 32; version++) {
    assert.ok(repo.register(definition({ version, cost: version / 100 })));
  }
  assert.equal(repo.register(definition({ version: 33 })), null);
  assert.match(repo.lastError() ?? '', /capacity/);

  const many = new InterfaceRepository();
  for (let index = 0; index < 128; index++) {
    assert.ok(many.register(definition({ id: `interface-${index}` })));
  }
  assert.equal(many.register(definition({ id: 'overflow' })), null);
  assert.match(many.lastError() ?? '', /capacity/);
});

test('interface repository: malformed values and secret-bearing extra fields are rejected or ignored', () => {
  const repo = new InterfaceRepository();
  for (const bad of [
    definition({ id: '' }),
    definition({ id: 'bad id' }),
    definition({ kind: 'unknown' as never }),
    definition({ cost: Number.NaN }),
    definition({ reliability: 2 }),
    definition({ supportedKinds: ['click', 3] as never }),
    definition({ provenance: ['ok', 'bad\u0000'] }),
    definition({ reason: 'x'.repeat(513) }),
  ]) {
    assert.equal(repo.register(bad), null);
    assert.ok(repo.lastError());
  }
  const withExtra = { ...definition({ id: 'extra' }), text: 'TOP-SECRET', approval_token: 'APR-SECRET' };
  const registered = repo.register(withExtra)!;
  assert.ok(registered);
  assert.doesNotMatch(JSON.stringify(registered), /TOP-SECRET|APR-SECRET/);
});

test('interface repository: list order and digests are deterministic across input permutations', () => {
  const a = definition({ id: 'zeta', supportedKinds: ['type', 'click'], provenance: ['z', 'a'] });
  const b = definition({ id: 'alpha', supportedKinds: ['scroll', 'click'], provenance: ['b', 'a'] });
  const first = new InterfaceRepository();
  first.register(a);
  first.register(b);
  const second = new InterfaceRepository();
  second.register({ ...b, supportedKinds: [...b.supportedKinds].reverse(), provenance: [...b.provenance].reverse() });
  second.register({ ...a, supportedKinds: [...a.supportedKinds].reverse(), provenance: [...a.provenance].reverse() });
  assert.deepEqual(first.list(), second.list());
  assert.deepEqual(first.list().map(item => item.id), ['alpha', 'zeta']);
});
