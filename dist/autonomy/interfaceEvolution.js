// Frontier held-out interface evolution: deterministic, bounded, proposal-only.
// Inspired by Agent S4; candidates never register, activate, route, or execute.
import { canonicalDigest as digest } from '../contentDigest.js';
import { clampUnit, isUnit as unit, positiveLimit as boundedCount } from '../dialects/numbers.js';
import { compareText as compareCodePoints } from '../dialects/textOrder.js';
import { createHash } from 'node:crypto';
import { CAPABILITY_KINDS } from './capabilityKinds.js';
import { digestInterfaceDefinitionInput, normalizeInterfaceDefinitionInput, } from './interfaceRepository.js';
const DEFAULT_CANDIDATES = 16;
const MAX_CANDIDATES = 64;
const MAX_TASKS = 128;
const MAX_ACTION_KINDS = 32;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const KIND_SET = new Set(CAPABILITY_KINDS);
function cleanList(value) {
    if (!Array.isArray(value) || value.length > MAX_ACTION_KINDS)
        return null;
    const out = [];
    for (const item of value) {
        if (typeof item !== 'string')
            return null;
        const text = item.normalize('NFKC').replace(/\s+/g, ' ').trim();
        if (text === '' || text.length > 64 || CONTROL_RE.test(text))
            return null;
        out.push(text);
    }
    return [...new Set(out)].sort(compareCodePoints);
}
function normalizeTask(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const id = typeof raw.id === 'string' ? raw.id.normalize('NFKC').trim() : '';
    if (id === '' || id.length > 128 || CONTROL_RE.test(id) || !KIND_SET.has(raw.kind))
        return null;
    const actionKinds = cleanList(raw.actionKinds);
    if (actionKinds === null || actionKinds.length === 0)
        return null;
    if (raw.maxCost !== undefined && !unit(raw.maxCost))
        return null;
    if (raw.minReliability !== undefined && !unit(raw.minReliability))
        return null;
    if (raw.requireVerifiable !== undefined && typeof raw.requireVerifiable !== 'boolean')
        return null;
    if (raw.allowSideEffect !== undefined && typeof raw.allowSideEffect !== 'boolean')
        return null;
    if (raw.weight !== undefined && !unit(raw.weight))
        return null;
    return {
        id,
        kind: raw.kind,
        actionKinds,
        ...(raw.maxCost !== undefined ? { maxCost: raw.maxCost } : {}),
        ...(raw.minReliability !== undefined ? { minReliability: raw.minReliability } : {}),
        ...(raw.requireVerifiable !== undefined ? { requireVerifiable: raw.requireVerifiable } : {}),
        ...(raw.allowSideEffect !== undefined ? { allowSideEffect: raw.allowSideEffect } : {}),
        weight: raw.weight ?? 1,
    };
}
function normalizeTasks(values) {
    if (!Array.isArray(values) || values.length === 0 || values.length > MAX_TASKS)
        return null;
    const out = [];
    for (const value of values) {
        const task = normalizeTask(value);
        if (task === null)
            return null;
        out.push(task);
    }
    return out.sort((a, b) => compareCodePoints(a.id, b.id));
}
function randomUnit(seed, counter, salt) {
    const bytes = createHash('sha256').update(seed).update('\u0000').update(String(counter)).update('\u0000').update(salt).digest();
    return bytes.readUInt32BE(0) / 4294967296;
}
function candidateDigest(definition) {
    return digestInterfaceDefinitionInput(definition);
}
function evolutionProvenance(base, donor, marker) {
    const merged = [...new Set([...base, ...donor])].sort(compareCodePoints);
    return [...new Set([...merged.slice(0, 15), marker])].sort(compareCodePoints);
}
function mutate(base, seed, index) {
    const cost = clampUnit(base.cost + (randomUnit(seed, index, 'cost') - 0.5) * 2);
    const reliability = clampUnit(base.reliability + (randomUnit(seed, index, 'reliability') - 0.5) * 2);
    const supportedKinds = [...base.supportedKinds];
    if (supportedKinds.length > 1 && randomUnit(seed, index, 'drop') < 0.25) {
        supportedKinds.splice(Math.floor(randomUnit(seed, index, 'drop-index') * supportedKinds.length), 1);
    }
    return {
        ...base,
        version: base.version + 1,
        supportedKinds: supportedKinds.sort(compareCodePoints),
        cost,
        reliability,
        reason: `held-out interface mutation ${digest(seed).slice(0, 12)}`,
        provenance: evolutionProvenance(base.provenance, [], 'interface-evolution:mutation'),
    };
}
function crossover(base, donor, seed, index) {
    const combined = [...new Set([...base.supportedKinds, ...donor.supportedKinds])].sort(compareCodePoints);
    const supportedKinds = combined.length <= MAX_ACTION_KINDS
        ? combined
        : [...base.supportedKinds, ...combined.filter(kind => !base.supportedKinds.includes(kind))].slice(0, MAX_ACTION_KINDS).sort(compareCodePoints);
    return {
        ...base,
        version: base.version + 1,
        supportedKinds,
        cost: clampUnit(randomUnit(seed, index, 'pick-cost') < 0.5 ? base.cost : donor.cost),
        reliability: clampUnit(randomUnit(seed, index, 'pick-reliability') < 0.5 ? base.reliability : donor.reliability),
        reason: `held-out interface crossover ${digest(seed).slice(0, 12)}`,
        provenance: evolutionProvenance(base.provenance, donor.provenance, 'interface-evolution:crossover'),
    };
}
function generateCandidates(base, donor, seed, maxCandidates) {
    const out = [];
    const seen = new Set();
    for (let index = 0; index < maxCandidates; index++) {
        const candidate = donor !== undefined && index % 3 === 0
            ? crossover(base, donor, seed, index)
            : mutate(base, seed, index);
        const key = candidateDigest(candidate);
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(candidate);
    }
    return out;
}
function taskScore(definition, task) {
    if (definition.kind !== task.kind || !task.actionKinds.every(kind => definition.supportedKinds.includes(kind)))
        return 0;
    if (task.maxCost !== undefined && definition.cost > task.maxCost)
        return 0;
    if (task.minReliability !== undefined && definition.reliability < task.minReliability)
        return 0;
    if (task.requireVerifiable === true && !definition.verifiable)
        return 0;
    if (task.allowSideEffect === false && definition.sideEffect)
        return 0;
    return (task.weight ?? 1) * (0.45 * definition.reliability +
        0.35 * (1 - definition.cost) +
        0.10 * (definition.verifiable ? 1 : 0) +
        0.10 * (definition.sideEffect ? 0 : 1));
}
function score(definition, tasks) {
    const totalWeight = tasks.reduce((sum, task) => sum + (task.weight ?? 1), 0);
    if (totalWeight <= 0)
        return 0;
    return tasks.reduce((sum, task) => sum + taskScore(definition, task), 0) / totalWeight;
}
function proposalDigest(proposal) {
    return digest(proposal);
}
function cleanSeed(value) {
    if (typeof value !== 'string')
        return null;
    const seed = value.normalize('NFKC').trim();
    return seed !== '' && seed.length <= 256 && !CONTROL_RE.test(seed) ? seed : null;
}
function disjointTaskIds(train, validation) {
    const ids = new Set();
    for (const task of [...train, ...validation]) {
        if (ids.has(task.id))
            return false;
        ids.add(task.id);
    }
    return true;
}
/** Generate a held-out validated candidate without registering or activating it. */
export function proposeInterfaceEvolution(request) {
    try {
        if (!request || typeof request !== 'object')
            return null;
        const base = normalizeInterfaceDefinitionInput(request.base);
        if (base === null)
            return null;
        const donor = request.donor === undefined ? null : normalizeInterfaceDefinitionInput(request.donor);
        if (request.donor !== undefined && (donor === null || donor.kind !== base.kind))
            return null;
        const trainTasks = normalizeTasks(request.trainTasks);
        const validationTasks = normalizeTasks(request.validationTasks);
        if (trainTasks === null || validationTasks === null || !disjointTaskIds(trainTasks, validationTasks))
            return null;
        const seed = cleanSeed(request.seed);
        if (seed === null)
            return null;
        const maxCandidates = boundedCount(request.maxCandidates, DEFAULT_CANDIDATES, MAX_CANDIDATES);
        const minValidationGain = request.minValidationGain === undefined ? 0.01 : request.minValidationGain;
        const maxTrainRegression = request.maxTrainRegression === undefined ? 0.01 : request.maxTrainRegression;
        if (!unit(minValidationGain) || !unit(maxTrainRegression))
            return null;
        const candidates = generateCandidates(base, donor ?? undefined, seed, maxCandidates);
        if (candidates.length === 0)
            return null;
        const baseline = {
            train: score(base, trainTasks),
            validation: score(base, validationTasks),
        };
        const evaluated = candidates.map(candidate => ({
            candidate,
            scores: { train: score(candidate, trainTasks), validation: score(candidate, validationTasks) },
        }));
        const eligible = evaluated.filter(item => item.scores.validation >= baseline.validation + minValidationGain &&
            item.scores.train >= baseline.train - maxTrainRegression);
        if (eligible.length === 0)
            return null;
        eligible.sort((a, b) => b.scores.validation - a.scores.validation ||
            b.scores.train - a.scores.train ||
            a.candidate.cost - b.candidate.cost ||
            compareCodePoints(candidateDigest(a.candidate), candidateDigest(b.candidate)));
        const winner = eligible[0];
        const candidate = {
            ...winner.candidate,
            supportedKinds: [...winner.candidate.supportedKinds],
            provenance: [...winner.candidate.provenance],
            digest: candidateDigest(winner.candidate),
        };
        const mutationCount = candidates.filter(candidate => candidate.provenance.includes('interface-evolution:mutation')).length;
        const crossoverCount = candidates.filter(candidate => candidate.provenance.includes('interface-evolution:crossover')).length;
        const proposal = {
            version: 1,
            seedDigest: digest(seed),
            baseDigest: candidateDigest(base),
            donorDigest: donor === null ? null : candidateDigest(donor),
            candidate,
            baseline,
            candidateScores: winner.scores,
            validationGain: winner.scores.validation - baseline.validation,
            trainRegression: Math.max(0, baseline.train - winner.scores.train),
            audit: {
                candidateCount: candidates.length,
                operators: {
                    mutation: mutationCount,
                    crossover: crossoverCount,
                },
                trainTasks: trainTasks.length,
                validationTasks: validationTasks.length,
                trainDigest: digest(trainTasks),
                validationDigest: digest(validationTasks),
                reasonCodes: ['held-out-validation', 'no-train-regression', candidate.provenance.includes('interface-evolution:mutation') ? 'mutation' : 'crossover'],
            },
        };
        return { ...proposal, digest: proposalDigest(proposal) };
    }
    catch {
        return null;
    }
}
/** Resolve an active repository definition and propose its next version; never mutates the repository. */
export function proposeInterfaceRepositoryEvolution(repository, input) {
    try {
        if (!repository || typeof repository.resolve !== 'function' || !input || typeof input !== 'object')
            return null;
        const base = repository.resolve(input.id);
        if (base === null)
            return null;
        const donor = input.donorId === undefined ? null : repository.resolve(input.donorId);
        if (input.donorId !== undefined && donor === null)
            return null;
        return proposeInterfaceEvolution({
            base,
            ...(donor === null ? {} : { donor }),
            trainTasks: input.trainTasks,
            validationTasks: input.validationTasks,
            seed: input.seed,
            ...(input.maxCandidates !== undefined ? { maxCandidates: input.maxCandidates } : {}),
            ...(input.minValidationGain !== undefined ? { minValidationGain: input.minValidationGain } : {}),
            ...(input.maxTrainRegression !== undefined ? { maxTrainRegression: input.maxTrainRegression } : {}),
        });
    }
    catch {
        return null;
    }
}
