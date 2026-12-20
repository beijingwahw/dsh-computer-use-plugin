import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { proposeInterfaceEvolution, proposeInterfaceRepositoryEvolution } = require('../dist/autonomy/interfaceEvolution.js');
const { InterfaceRepository } = require('../dist/autonomy/interfaceRepository.js');

function definition(overrides: Record<string, unknown> = {}) {
  return {
    id: 'web-choice', version: 1, kind: 'web-dom', supportedKinds: ['click'],
    cost: 0.9, reliability: 0.1, sideEffect: false, verifiable: true,
    reason: 'baseline', provenance: ['baseline'], ...overrides,
  };
}

function task(id: string, actionKinds = ['click']) {
  return { id, kind: 'web-dom', actionKinds, maxCost: 0.3, minReliability: 0.8, weight: 1 };
}

test('dist interface evolution: public proposal API is deterministic and proposal-only', () => {
  const repository = new InterfaceRepository();
  repository.register(definition());
  repository.register(definition({ id: 'web-drag', supportedKinds: ['drag'], cost: 0.1, reliability: 0.9 }));
  const before = repository.snapshot();
  const input = {
    id: 'web-choice', donorId: 'web-drag',
    trainTasks: [task('train-click')], validationTasks: [task('validation-drag', ['drag'])],
    seed: 'dist-seed', maxCandidates: 12,
  };
  const left = proposeInterfaceRepositoryEvolution(repository, input);
  const right = proposeInterfaceRepositoryEvolution(repository, input);
  assert.ok(left);
  assert.deepEqual(left, right);
  assert.deepEqual(repository.snapshot(), before);
  assert.equal(left.candidate.id, 'web-choice');
  assert.equal(left.candidate.version, 2);
  assert.deepEqual(left.candidate.supportedKinds, ['click', 'drag']);
  assert.match(left.digest, /^[0-9a-f]{64}$/);
  assert.ok(repository.register(left.candidate));
  assert.equal(repository.resolve('web-choice')?.version, 2);
  assert.ok(repository.rollback('web-choice', 1));
});

test('dist interface evolution: malformed isolation and impossible gain fail closed', () => {
  assert.equal(proposeInterfaceEvolution(null), null);
  assert.equal(proposeInterfaceEvolution({
    base: definition(), trainTasks: [task('same')], validationTasks: [task('same')], seed: 's',
  }), null);
  assert.equal(proposeInterfaceEvolution({
    base: definition({ cost: 0, reliability: 1 }), trainTasks: [task('t')], validationTasks: [task('v')], seed: 's', minValidationGain: 1,
  }), null);
});
