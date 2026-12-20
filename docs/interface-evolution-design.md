# Held-Out Interface Evolution Proposal Design

## Goal

Implement the next stage of Agent S4 / *Evolving Agent Interfaces* as a deterministic, bounded, **proposal-only** capability. A host may ask the repository to evolve interface metadata against a synthetic or recorded task suite, but the module never registers, activates, routes, or executes a candidate automatically.

Research basis: Agent S4 reports that fixed task agents can benefit from evolved interface repositories when mutation/crossover is selected on held-out validation evidence. This repository adopts the governance pattern, not the paper's measured benefit: no SOTA or automatic-evolution claim is made.

## Core contract

```ts
interface InterfaceEvolutionTask {
  id: string;
  kind: CapabilityKind;
  actionKinds: string[];
  maxCost?: number;
  minReliability?: number;
  requireVerifiable?: boolean;
  allowSideEffect?: boolean;
  weight?: number;
}

interface InterfaceEvolutionRequest {
  base: InterfaceDefinitionInput;
  donor?: InterfaceDefinitionInput;
  trainTasks: readonly InterfaceEvolutionTask[];
  validationTasks: readonly InterfaceEvolutionTask[];
  seed: string;
  maxCandidates?: number;
  minValidationGain?: number;
  maxTrainRegression?: number;
}
```

`proposeInterfaceEvolution(request)` returns either a secret-safe `InterfaceEvolutionProposal` or `null`. `proposeInterfaceRepositoryEvolution(repository, input)` resolves the active base/donor from an `InterfaceRepositoryPort` and delegates to the pure core; it does not mutate the repository.

## Isolation and determinism

- Training and validation task arrays are separate inputs.
- Task IDs must be unique within and across both splits; overlap rejects the whole request.
- Candidate generation uses only `base`, optional `donor`, `seed`, and `maxCandidates`. Validation tasks are read only after candidates are frozen.
- The seed is hashed with SHA-256 and expanded through a deterministic counter stream. No wall clock, locale ordering, or `Math.random()` is used.
- Candidate ordering and tie-breaking use code-point comparison and canonical digests.

## Mutation and crossover bounds

- `id`, `version`, `kind`, `sideEffect`, and `verifiable` are safety/identity fields and cannot be mutated.
- `version` is always `base.version + 1`.
- `cost` and `reliability` mutate within `[0,1]` by bounded steps.
- `supportedKinds` may only retain, remove, or combine action kinds already present in the parents. Evolution cannot invent a new action family.
- `reason` and `provenance` are replaced or merged with fixed, secret-safe evolution markers.
- A donor must have the same `kind`; the candidate always keeps the base `id`. Incompatible donors are rejected.
- Default 16 candidates, hard maximum 64; task splits are bounded to 128 each.

## Scoring and selection

Each task contributes a weighted suitability score only when the candidate:

- matches the required capability kind;
- supports every required action kind;
- stays within `maxCost`;
- meets `minReliability`;
- satisfies `requireVerifiable`;
- respects `allowSideEffect`.

Eligible score:

`weight × (0.45×reliability + 0.35×(1−cost) + 0.10×verifiable + 0.10×!sideEffect)`

Scores are normalized by total task weight. A proposal is emitted only if:

- validation score ≥ baseline validation + `minValidationGain`;
- training score ≥ baseline training − `maxTrainRegression`.

The winner is ranked by validation score, training score, lower cost, then canonical digest.

## Proposal audit

A proposal contains:

- base/donor/candidate canonical SHA-256 digests;
- candidate metadata with sequential version;
- baseline and candidate train/validation scores;
- validation gain and training regression;
- operator counts and candidate count;
- split task counts and split digests;
- fixed reason codes such as `held-out-validation`, `no-train-regression`, `mutation`, and `crossover`.

The proposal never contains task text, typed input, file paths, screenshots, approval tokens, raw payloads, or runtime availability claims.

## Repository and safety boundary

- The repository's real runtime descriptors still determine `available`.
- A proposal is not an authorization, approval, execution plan, or completion oracle.
- The host must explicitly review, `register`, and `activate` a proposal; rollback remains available.
- Default autonomy behavior is unchanged because no config flag is flipped and no production loop calls the proposal API.
- Future work may add persistent proposal journals or automated evaluation harnesses, but automatic activation requires separate real paired A/B evidence and benchmark-integrity review.
