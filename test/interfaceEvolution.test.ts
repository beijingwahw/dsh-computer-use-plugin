import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  proposeInterfaceEvolution,
  proposeInterfaceRepositoryEvolution,
  type InterfaceEvolutionTask,
} from '../src/autonomy/interfaceEvolution.ts';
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
    cost: 0.9,
    reliability: 0.1,
    sideEffect: false,
    verifiable: true,
    reason: 'baseline interface',
    provenance: ['baseline'],
    ...overrides,
  };
}

function task(overrides: Partial<InterfaceEvolutionTask> = {}): InterfaceEvolutionTask {
  return {
    id: 'task-1',
    kind: 'web-dom',
    actionKinds: ['click'],
    maxCost: 0.3,
    minReliability: 0.8,
    weight: 1,
    ...overrides,
  };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    base: definition(),
    trainTasks: [task({ id: 'train-1' })],
    validationTasks: [task({ id: 'validation-1' })],
    seed: 'held-out-seed',
    maxCandidates: 64,
    ...overrides,
  };
}

test('interface evolution: deterministic held-out proposal preserves safety and identity fields', () => {
  const left = proposeInterfaceEvolution(request());
  const right = proposeInterfaceEvolution(request());
  assert.ok(left);
  assert.deepEqual(left, right);
  assert.equal(left.version, 1);
  assert.equal(left.candidate.id, 'web-choice');
  assert.equal(left.candidate.version, 2);
  assert.equal(left.candidate.kind, 'web-dom');
  assert.equal(left.candidate.sideEffect, false);
  assert.equal(left.candidate.verifiable, true);
  assert.ok(left.candidate.cost <= 0.3);
  assert.ok(left.candidate.reliability >= 0.8);
  assert.ok(left.validationGain >= 0.01);
  assert.equal(left.trainRegression, 0);
  assert.match(left.digest, /^[0-9a-f]{64}$/);
  assert.match(left.baseDigest, /^[0-9a-f]{64}$/);
  assert.equal(left.donorDigest, null);
  assert.deepEqual(left.audit.reasonCodes, ['held-out-validation', 'no-train-regression', 'mutation']);
  assert.ok(left.audit.candidateCount <= 64);
  assert.ok(left.audit.operators.mutation > 0);
  assert.equal(left.audit.operators.crossover, 0);
});

test('interface evolution: task order is canonical and extra secret fields are ignored', () => {
  const base = { ...definition(), text: 'TOP-SECRET', approval_token: 'APR-SECRET' };
  const train = [task({ id: 'b' }), task({ id: 'a' })];
  const validation = [task({ id: 'd' }), task({ id: 'c' })];
  const left = proposeInterfaceEvolution(request({ base, trainTasks: train, validationTasks: validation }));
  const right = proposeInterfaceEvolution(request({
    base,
    trainTasks: [...train].reverse(),
    validationTasks: [...validation].reverse(),
  }));
  assert.ok(left);
  assert.deepEqual(left, right);
  assert.doesNotMatch(JSON.stringify(left), /TOP-SECRET|APR-SECRET/);
});

test('interface evolution: crossover only combines parent action kinds and keeps base identity', () => {
  const proposal = proposeInterfaceEvolution(request({
    base: definition({ supportedKinds: ['click'] }),
    donor: definition({ id: 'web-drag', supportedKinds: ['drag'], cost: 0.1, reliability: 0.9 }),
    trainTasks: [task({ id: 'train-click', actionKinds: ['click'] })],
    validationTasks: [task({ id: 'validation-drag', actionKinds: ['drag'] })],
    maxCandidates: 12,
  }));
  assert.ok(proposal);
  assert.equal(proposal.candidate.id, 'web-choice');
  assert.equal(proposal.donorDigest?.length, 64);
  assert.deepEqual(proposal.candidate.supportedKinds, ['click', 'drag']);
  assert.ok(proposal.audit.operators.crossover > 0);
  assert.deepEqual(proposal.audit.reasonCodes, ['held-out-validation', 'no-train-regression', 'crossover']);
});

test('interface evolution: impossible validation gain and malformed isolation inputs return null', () => {
  assert.equal(proposeInterfaceEvolution(request({ minValidationGain: 1 })), null);
  assert.equal(proposeInterfaceEvolution(request({ trainTasks: [] })), null);
  assert.equal(proposeInterfaceEvolution(request({ validationTasks: [] })), null);
  assert.equal(proposeInterfaceEvolution(request({
    trainTasks: [task({ id: 'same' })],
    validationTasks: [task({ id: 'same' })],
  })), null);
  assert.equal(proposeInterfaceEvolution(request({ donor: definition({ kind: 'file' }) })), null);
  assert.equal(proposeInterfaceEvolution(request({ seed: '   ' })), null);
  assert.equal(proposeInterfaceEvolution(request({ maxCandidates: 0 })) !== null, true);
  assert.equal(proposeInterfaceEvolution(request({ trainTasks: [task({ maxCost: 2 })] })), null);
  assert.equal(proposeInterfaceEvolution(request({ validationTasks: [task({ actionKinds: [] })] })), null);
  assert.equal(proposeInterfaceEvolution(null as never), null);
});

test('interface evolution: candidate and task capacities stay bounded', () => {
  const proposal = proposeInterfaceEvolution(request({
    base: definition({ supportedKinds: ['click', 'type'], provenance: Array.from({ length: 16 }, (_, index) => `p-${index}`) }),
    maxCandidates: 999,
  }));
  assert.ok(proposal);
  assert.ok(proposal.audit.candidateCount <= 64);
  assert.ok(proposal.candidate.supportedKinds.length <= 32);
  assert.ok(proposal.candidate.provenance.length <= 16);
  assert.equal(proposeInterfaceEvolution(request({
    trainTasks: Array.from({ length: 129 }, (_, index) => task({ id: `t-${index}` })),
  })), null);
});

test('interface evolution: repository integration proposes without mutating and supports explicit rollback', () => {
  const repository = new InterfaceRepository();
  repository.register(definition());
  repository.register(definition({ id: 'web-drag', supportedKinds: ['drag'], cost: 0.1, reliability: 0.9 }));
  const before = repository.snapshot();
  const proposal = proposeInterfaceRepositoryEvolution(repository, {
    id: 'web-choice',
    donorId: 'web-drag',
    trainTasks: [task({ id: 'train-click', actionKinds: ['click'] })],
    validationTasks: [task({ id: 'validation-drag', actionKinds: ['drag'] })],
    seed: 'repository-seed',
    maxCandidates: 12,
  });
  assert.ok(proposal);
  assert.deepEqual(repository.snapshot(), before);
  assert.ok(repository.register(proposal.candidate));
  assert.equal(repository.resolve('web-choice')?.version, 2);
  assert.ok(repository.rollback('web-choice', 1));
  assert.equal(repository.resolve('web-choice')?.version, 1);
  assert.equal(proposeInterfaceRepositoryEvolution(repository, {
    id: 'missing',
    trainTasks: [task()],
    validationTasks: [task({ id: 'v' })],
    seed: 's',
  }), null);
  assert.equal(proposeInterfaceRepositoryEvolution({
    resolve: () => { throw new Error('offline'); },
  } as never, {
    id: 'web-choice',
    trainTasks: [task()],
    validationTasks: [task({ id: 'v' })],
    seed: 's',
  }), null);
});
