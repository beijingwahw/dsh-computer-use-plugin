// Deterministic validated replay for concurrent computer-use branches.
//
// A branch may retain expensive model decisions while its cheap tool calls are
// replayed against a newer live head. The replay planner never contains raw
// labels, paths, text, or payloads. It compares only digest-bound read/write
// observations and returns a bounded plan for a trusted host executor.
import { exactKeys, isRecord, validDigest } from '../dialects/recordShape';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../dialects/canonical';

const MAX_STEPS = 128;
const MAX_READS_PER_STEP = 32;
const MAX_WRITES_PER_STEP = 32;
const MAX_HEAD_OBSERVATIONS = 512;

export type ValidatedReplayStepKind = 'model' | 'tool';

export interface ValidatedReplayObservation {
  keyDigest: string;
  stateDigest: string | null;
}

export interface ValidatedReplayWrite {
  keyDigest: string;
  beforeStateDigest: string | null;
  afterStateDigest: string;
  replayable: boolean;
  externalEffect: boolean;
}

export interface ValidatedReplayStep {
  index: number;
  kind: ValidatedReplayStepKind;
  actionDigest: string;
  modelReplyDigest: string | null;
  /** Model steps must include a digest of the complete reconstructed input. */
  reads: ValidatedReplayObservation[];
  writes: ValidatedReplayWrite[];
}

export interface ValidatedReplayTrace {
  version: 1;
  branchDigest: string;
  baseRevisionDigest: string;
  steps: ValidatedReplayStep[];
  digest: string;
}

export interface ValidatedReplayHead {
  revisionDigest: string;
  observations: ValidatedReplayObservation[];
}

export interface ValidatedReplayInput {
  trace: ValidatedReplayTrace;
  head: ValidatedReplayHead;
  maxSteps?: number;
}

export interface ValidatedReplayPlanStep {
  index: number;
  kind: 'model-reuse' | 'tool-replay';
  actionDigest: string;
  modelReplyDigest: string | null;
  writeCount: number;
}

export type ValidatedReplayStatus = 'replayable' | 'conflict' | 'invalid' | 'capacity';

export interface ValidatedReplayResult {
  version: 1;
  status: ValidatedReplayStatus;
  traceDigest: string;
  baseRevisionDigest: string;
  headRevisionDigest: string;
  reusedModelSteps: number;
  replayedToolSteps: number;
  conflictKeyDigests: string[];
  invalidStepIndexes: number[];
  plan: ValidatedReplayPlanStep[];
  digest: string;
}

export interface ValidatedReplayPort {
  plan(input: ValidatedReplayInput): ValidatedReplayResult;
}

function digest(value: unknown): string {
  try {
    return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
  } catch {
    return '';
  }
}

function validNullableDigest(value: unknown): value is string | null {
  return value === null || validDigest(value);
}

function validObservation(value: unknown): value is ValidatedReplayObservation {
  return isRecord(value) && exactKeys(value, ['keyDigest', 'stateDigest']) &&
    validDigest(value.keyDigest) && validNullableDigest(value.stateDigest);
}

function validWrite(value: unknown): value is ValidatedReplayWrite {
  return isRecord(value) && exactKeys(value, [
    'keyDigest', 'beforeStateDigest', 'afterStateDigest', 'replayable', 'externalEffect',
  ]) && validDigest(value.keyDigest) && validNullableDigest(value.beforeStateDigest) &&
    validDigest(value.afterStateDigest) && typeof value.replayable === 'boolean' &&
    typeof value.externalEffect === 'boolean';
}

function validStep(value: unknown, expectedIndex: number): value is ValidatedReplayStep {
  return isRecord(value) && exactKeys(value, ['index', 'kind', 'actionDigest', 'modelReplyDigest', 'reads', 'writes']) &&
    value.index === expectedIndex && (value.kind === 'model' || value.kind === 'tool') &&
    validDigest(value.actionDigest) && validNullableDigest(value.modelReplyDigest) &&
    Array.isArray(value.reads) && value.reads.length <= MAX_READS_PER_STEP && Array.from(value.reads).every(validObservation) &&
    new Set(value.reads.map(item => item.keyDigest)).size === value.reads.length &&
    Array.isArray(value.writes) && value.writes.length <= MAX_WRITES_PER_STEP && Array.from(value.writes).every(validWrite) &&
    new Set(value.writes.map(item => item.keyDigest)).size === value.writes.length &&
    (value.kind === 'model'
      ? value.modelReplyDigest !== null && value.reads.some(row => row.stateDigest !== null) && value.writes.length === 0
      : value.modelReplyDigest === null && value.reads.length + value.writes.length > 0);
}

export function isValidatedReplayTrace(value: unknown): value is ValidatedReplayTrace {
  if (!isRecord(value) || !exactKeys(value, ['version', 'branchDigest', 'baseRevisionDigest', 'steps', 'digest']) ||
      value.version !== 1 || !validDigest(value.branchDigest) || !validDigest(value.baseRevisionDigest) ||
      !validDigest(value.digest) || !Array.isArray(value.steps) || value.steps.length === 0 ||
      value.steps.length > MAX_STEPS || !Array.from(value.steps).every((step, index) => validStep(step, index))) return false;
  const { digest: _digest, ...base } = value;
  return digest(base) === value.digest;
}

function validHead(value: unknown): value is ValidatedReplayHead {
  return isRecord(value) && exactKeys(value, ['revisionDigest', 'observations']) &&
    validDigest(value.revisionDigest) && Array.isArray(value.observations) &&
    value.observations.length <= MAX_HEAD_OBSERVATIONS && Array.from(value.observations).every(validObservation) &&
    new Set(value.observations.map(item => item.keyDigest)).size === value.observations.length;
}

function resultDigest(result: Omit<ValidatedReplayResult, 'digest'>): string {
  return digest(result);
}

function finish(input: Omit<ValidatedReplayResult, 'digest'>): ValidatedReplayResult {
  return { ...input, digest: resultDigest(input) };
}

function invalidResult(input: ValidatedReplayInput, status: 'invalid' | 'capacity', invalidStepIndexes: number[] = []): ValidatedReplayResult {
  const trace = isRecord(input) && isRecord(input.trace) ? input.trace : null;
  const head = isRecord(input) && isRecord(input.head) ? input.head : null;
  const baseRevisionDigest = trace && validDigest(trace.baseRevisionDigest) ? trace.baseRevisionDigest : '';
  const headRevisionDigest = head && validDigest(head.revisionDigest) ? head.revisionDigest : '';
  return finish({
    version: 1,
    status,
    traceDigest: trace && validDigest(trace.digest) ? trace.digest : '',
    baseRevisionDigest,
    headRevisionDigest,
    reusedModelSteps: 0,
    replayedToolSteps: 0,
    conflictKeyDigests: [],
    invalidStepIndexes,
    plan: [],
  });
}

export function makeValidatedReplayTrace(input: Omit<ValidatedReplayTrace, 'digest'>): ValidatedReplayTrace {
  const base = input;
  return { ...base, digest: digest(base) };
}

export function planValidatedReplay(input: ValidatedReplayInput): ValidatedReplayResult {
  if (!isRecord(input) || !isValidatedReplayTrace(input.trace) || !validHead(input.head)) {
    return invalidResult(input, 'invalid');
  }
  const maxSteps = input.maxSteps === undefined ? MAX_STEPS : input.maxSteps;
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) return invalidResult(input, 'invalid');
  if (input.trace.steps.length > maxSteps) return invalidResult(input, 'capacity');

  const state = new Map(input.head.observations.map(row => [row.keyDigest, row.stateDigest]));
  const conflicts = new Set<string>();
  const invalidSteps = new Set<number>();
  const plan: ValidatedReplayPlanStep[] = [];
  let reusedModelSteps = 0;
  let replayedToolSteps = 0;

  for (const step of input.trace.steps) {
    let stepValid = true;
    for (const read of step.reads) {
      if (!state.has(read.keyDigest) || state.get(read.keyDigest) !== read.stateDigest) {
        conflicts.add(read.keyDigest);
        stepValid = false;
      }
    }
    for (const write of step.writes) {
      if (!write.replayable || write.externalEffect || state.get(write.keyDigest) !== write.beforeStateDigest) {
        conflicts.add(write.keyDigest);
        stepValid = false;
      }
    }
    if (!stepValid) {
      invalidSteps.add(step.index);
      continue;
    }
    plan.push({
      index: step.index,
      kind: step.kind === 'model' ? 'model-reuse' : 'tool-replay',
      actionDigest: step.actionDigest,
      modelReplyDigest: step.modelReplyDigest,
      writeCount: step.writes.length,
    });
    if (step.kind === 'model') reusedModelSteps++;
    else replayedToolSteps++;
    for (const write of step.writes) state.set(write.keyDigest, write.afterStateDigest);
  }

  const status: ValidatedReplayStatus = conflicts.size > 0 || invalidSteps.size > 0 ? 'conflict' : 'replayable';
  return finish({
    version: 1,
    status,
    traceDigest: input.trace.digest,
    baseRevisionDigest: input.trace.baseRevisionDigest,
    headRevisionDigest: input.head.revisionDigest,
    reusedModelSteps: status === 'replayable' ? reusedModelSteps : 0,
    replayedToolSteps: status === 'replayable' ? replayedToolSteps : 0,
    conflictKeyDigests: [...conflicts].sort(),
    invalidStepIndexes: [...invalidSteps].sort((a, b) => a - b),
    plan: status === 'replayable' ? plan : [],
  });
}

export class ValidatedReplayPlanner implements ValidatedReplayPort {
  plan(input: ValidatedReplayInput): ValidatedReplayResult {
    try { return planValidatedReplay(input); } catch { return invalidResult(input, 'invalid'); }
  }
}

