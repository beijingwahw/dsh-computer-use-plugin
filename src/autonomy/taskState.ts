// Frontier Task State Ledger: bounded, deterministic, secret-safe long-horizon state.
// This is an observation/planning sidecar. GoalStateMachine and the independent
// final-state observer remain the only authorities for completion.
import { finiteOr as finite, safeCount } from '../dialects/numbers';
import { isRecord } from '../dialects/recordShape';
import type { GoalPhase, GoalProgress, GoalSpec } from './goalState';
import type { PolicyAction, StepOutcome } from './policyEngine';
import type { FinalStateObservation } from './runtime.deps';
import type { TaskSemanticUpdate } from './semanticUpdates';

export type TaskCriterionStatus = 'unverified' | 'met' | 'violated';
export type TaskConstraintStatus = 'active' | 'stale' | 'invalidated' | 'superseded';
export type TaskCheckpointStatus = 'pending' | 'pass' | 'fail' | 'error';

export interface TaskStateCriterion {
  index: number;
  text: string;
  status: TaskCriterionStatus;
  updatedAt: number;
  evidenceRefs: string[];
}

export interface TaskStateConstraint {
  id: string;
  key: string;
  text: string;
  source: string;
  status: TaskConstraintStatus;
  at: number;
}

export interface TaskStateCheckpoint {
  id: string;
  index: number;
  kind: string;
  status: TaskCheckpointStatus;
  at: number;
  evidenceLength: number;
}

export interface TaskStateFact {
  id: string;
  subject: string;
  claim: string;
  source: string;
  status: 'active' | 'stale' | 'invalidated' | 'superseded' | 'conflicted';
  at: number;
  evidenceRef: string;
}

export interface TaskStateAction {
  seq: number;
  kind: string;
  targetLabel: string;
  outcome: StepOutcome;
  riskTier: string;
  physicalDispatches: number | null;
  at: number;
}

export interface TaskStateEvent {
  seq: number;
  type: string;
  at: number;
  revision: number;
  detail: string;
}

export interface TaskStateSnapshot {
  sessionId: string;
  surface: string | null;
  goal: string;
  phase: GoalPhase;
  stepIndex: number;
  specRevision: string | null;
  revision: number;
  startedAt: number;
  updatedAt: number;
  finalStatus: FinalStateObservation['status'] | null;
  criteria: TaskStateCriterion[];
  constraints: TaskStateConstraint[];
  checkpoints: TaskStateCheckpoint[];
  facts: TaskStateFact[];
  recentActions: TaskStateAction[];
  recentEvents: TaskStateEvent[];
  counters: {
    nextId: number;
    nextEventSeq: number;
    nextActionSeq: number;
  };
  stats: {
    criteria: number;
    constraints: number;
    checkpoints: number;
    facts: number;
    actions: number;
    events: number;
    evictedConstraints: number;
    evictedCheckpoints: number;
    evictedFacts: number;
    evictedActions: number;
    evictedEvents: number;
  };
}

export interface TaskStatePending {
  revision: number;
  unmetCriteria: string[];
  activeConstraints: string[];
  staleFacts: number;
  pendingCheckpoints: number;
}

export interface TaskStateBeginInput {
  spec: GoalSpec;
  sessionId?: string;
  surface?: string | null;
  at?: number;
}

export interface TaskStateSyncInput extends TaskStateBeginInput {
  progress: GoalProgress;
  specRevision?: string | null;
}

export interface TaskStateStepInput {
  action: PolicyAction;
  outcome: StepOutcome;
  at?: number;
  physicalDispatches?: number | null;
}

export interface TaskStateImportOptions {
  expected?: {
    sessionId?: string;
    surface?: string | null;
    goal?: string;
    successCriteria?: readonly string[];
  };
  /** When present, restore observation history but clear completion state for an explicit resume. */
  resumeAt?: number;
}

export interface TaskStateImportResult {
  ok: boolean;
  reason?: 'invalid-snapshot' | 'identity-mismatch';
}

export interface TaskStateLedgerPort {
  begin(input: TaskStateBeginInput): void;
  sync(input: TaskStateSyncInput): void;
  applySemanticUpdate(update: TaskSemanticUpdate): void;
  recordStep(input: TaskStateStepInput): void;
  recordFinalState(observation: FinalStateObservation): void;
  pending(): TaskStatePending;
  snapshot(): TaskStateSnapshot;
  importSnapshot(snapshot: unknown, options?: TaskStateImportOptions): TaskStateImportResult;
  reset(): void;
}

const DEFAULT_LIMITS = {
  criteria: 256,
  constraints: 128,
  checkpoints: 256,
  facts: 256,
  actions: 128,
  events: 512,
} as const;

interface TaskStateLimits {
  criteria: number;
  constraints: number;
  checkpoints: number;
  facts: number;
  actions: number;
  events: number;
}

function clip(value: unknown, max = 256): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function copyCriterion(value: TaskStateCriterion): TaskStateCriterion {
  return { ...value, evidenceRefs: [...value.evidenceRefs] };
}

function copyConstraint(value: TaskStateConstraint): TaskStateConstraint {
  return { ...value };
}

function copyCheckpoint(value: TaskStateCheckpoint): TaskStateCheckpoint {
  return { ...value };
}

function copyFact(value: TaskStateFact): TaskStateFact {
  return { ...value };
}

function copyAction(value: TaskStateAction): TaskStateAction {
  return { ...value };
}

function copyEvent(value: TaskStateEvent): TaskStateEvent {
  return { ...value };
}

function positiveCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function boundedText(value: unknown, max: number, allowEmpty = true): value is string {
  return typeof value === 'string' && value.length <= max && (allowEmpty || value.trim() !== '');
}

function entityId(value: unknown, prefix: 'constraint' | 'checkpoint' | 'fact'): value is string {
  return typeof value === 'string' && new RegExp(`^${prefix}:[1-9]\\d*$`).test(value);
}

export class TaskStateLedger implements TaskStateLedgerPort {
  private readonly limits: TaskStateLimits;
  private readonly now: () => number;
  private sessionId = '_anon';
  private surface: string | null = null;
  private goal = '';
  private phase: GoalPhase = 'planning';
  private stepIndex = 0;
  private specRevision: string | null = null;
  private revision = 0;
  private startedAt = 0;
  private updatedAt = 0;
  private finalStatus: FinalStateObservation['status'] | null = null;
  private criteria: TaskStateCriterion[] = [];
  private constraints: TaskStateConstraint[] = [];
  private checkpoints: TaskStateCheckpoint[] = [];
  private facts: TaskStateFact[] = [];
  private actions: TaskStateAction[] = [];
  private events: TaskStateEvent[] = [];
  private nextId = 1;
  private nextEventSeq = 1;
  private nextActionSeq = 1;
  private evictedConstraints = 0;
  private evictedCheckpoints = 0;
  private evictedFacts = 0;
  private evictedActions = 0;
  private evictedEvents = 0;

  constructor(options: {
    now?: () => number;
    maxCriteria?: number;
    maxConstraints?: number;
    maxCheckpoints?: number;
    maxFacts?: number;
    maxActions?: number;
    maxEvents?: number;
  } = {}) {
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    const bound = (value: unknown, fallback: number): number =>
      typeof value === 'number' && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : fallback;
    this.limits = {
      criteria: bound(options.maxCriteria, DEFAULT_LIMITS.criteria),
      constraints: bound(options.maxConstraints, DEFAULT_LIMITS.constraints),
      checkpoints: bound(options.maxCheckpoints, DEFAULT_LIMITS.checkpoints),
      facts: bound(options.maxFacts, DEFAULT_LIMITS.facts),
      actions: bound(options.maxActions, DEFAULT_LIMITS.actions),
      events: bound(options.maxEvents, DEFAULT_LIMITS.events),
    };
  }

  private at(value?: number): number {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    try { return finite(this.now()); } catch { return 0; }
  }

  private id(prefix: string): string {
    return `${prefix}:${this.nextId++}`;
  }

  private event(type: string, at: number, detail = ''): void {
    this.events.push({ seq: this.nextEventSeq++, type: clip(type, 64), at, revision: this.revision, detail: clip(detail, 256) });
    while (this.events.length > this.limits.events) {
      this.events.shift();
      this.evictedEvents++;
    }
  }

  importSnapshot(snapshot: unknown, options: TaskStateImportOptions = {}): TaskStateImportResult {
    try {
      if (!isRecord(snapshot)) return { ok: false, reason: 'invalid-snapshot' };
      const raw = snapshot;
      const sessionId = raw.sessionId;
      const surface = raw.surface;
      const goal = raw.goal;
      const phase = raw.phase;
      const stepIndex = raw.stepIndex;
      const specRevision = raw.specRevision;
      const revision = raw.revision;
      const startedAt = raw.startedAt;
      const updatedAt = raw.updatedAt;
      const finalStatus = raw.finalStatus;
      if (!boundedText(sessionId, 128, false) || !(surface === null || boundedText(surface, 256, false))) {
        return { ok: false, reason: 'invalid-snapshot' };
      }
      if (!boundedText(goal, 2_000) || !['planning', 'acting', 'verifying', 'blocked', 'achieved', 'failed', 'aborted'].includes(String(phase))) {
        return { ok: false, reason: 'invalid-snapshot' };
      }
      if (!safeCount(stepIndex) || !(specRevision === null || boundedText(specRevision, 256)) || !safeCount(revision) ||
          typeof startedAt !== 'number' || !Number.isFinite(startedAt) ||
          typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt < startedAt) {
        return { ok: false, reason: 'invalid-snapshot' };
      }
      if (!(finalStatus === null || finalStatus === 'pass' || finalStatus === 'fail' || finalStatus === 'unavailable' || finalStatus === 'error')) {
        return { ok: false, reason: 'invalid-snapshot' };
      }

      const criteria: TaskStateCriterion[] = [];
      if (!Array.isArray(raw.criteria) || raw.criteria.length > this.limits.criteria) return { ok: false, reason: 'invalid-snapshot' };
      const criterionIndices = new Set<number>();
      let previousCriterionIndex = -1;
      for (const item of raw.criteria) {
        if (!isRecord(item) || !safeCount(item.index) || !boundedText(item.text, 2_000, false) ||
            !['unverified', 'met', 'violated'].includes(String(item.status)) ||
            typeof item.updatedAt !== 'number' || !Number.isFinite(item.updatedAt) ||
            !Array.isArray(item.evidenceRefs) || item.evidenceRefs.length > 256 ||
            !item.evidenceRefs.every(ref => boundedText(ref, 256))) return { ok: false, reason: 'invalid-snapshot' };
        const index = item.index;
        if (criterionIndices.has(index) || index <= previousCriterionIndex) return { ok: false, reason: 'invalid-snapshot' };
        criterionIndices.add(index);
        previousCriterionIndex = index;
        criteria.push({
          index,
          text: item.text,
          status: item.status as TaskStateCriterion['status'],
          updatedAt: item.updatedAt,
          evidenceRefs: [...item.evidenceRefs] as string[],
        });
      }

      const ids = new Set<string>();
      let maxId = 0;
      const takeId = (value: unknown, prefix: 'constraint' | 'checkpoint' | 'fact'): string | null => {
        if (!entityId(value, prefix) || ids.has(value)) return null;
        ids.add(value);
        maxId = Math.max(maxId, Number(value.slice(value.indexOf(':') + 1)));
        return value;
      };

      const constraints: TaskStateConstraint[] = [];
      if (!Array.isArray(raw.constraints) || raw.constraints.length > this.limits.constraints) return { ok: false, reason: 'invalid-snapshot' };
      for (const item of raw.constraints) {
        if (!isRecord(item)) return { ok: false, reason: 'invalid-snapshot' };
        const id = takeId(item.id, 'constraint');
        if (id === null || !boundedText(item.key, 256, false) || !boundedText(item.text, 1_000) ||
            !boundedText(item.source, 80, false) || !['active', 'stale', 'invalidated', 'superseded'].includes(String(item.status)) ||
            typeof item.at !== 'number' || !Number.isFinite(item.at)) return { ok: false, reason: 'invalid-snapshot' };
        constraints.push({
          id,
          key: item.key,
          text: item.text,
          source: item.source,
          status: item.status as TaskStateConstraint['status'],
          at: item.at,
        });
      }

      const checkpoints: TaskStateCheckpoint[] = [];
      if (!Array.isArray(raw.checkpoints) || raw.checkpoints.length > this.limits.checkpoints) return { ok: false, reason: 'invalid-snapshot' };
      for (const item of raw.checkpoints) {
        if (!isRecord(item)) return { ok: false, reason: 'invalid-snapshot' };
        const id = takeId(item.id, 'checkpoint');
        if (id === null || !safeCount(item.index) || !boundedText(item.kind, 128, false) ||
            !['pending', 'pass', 'fail', 'error'].includes(String(item.status)) ||
            typeof item.at !== 'number' || !Number.isFinite(item.at) || !safeCount(item.evidenceLength)) {
          return { ok: false, reason: 'invalid-snapshot' };
        }
        checkpoints.push({
          id,
          index: item.index,
          kind: item.kind,
          status: item.status as TaskStateCheckpoint['status'],
          at: item.at,
          evidenceLength: item.evidenceLength,
        });
      }

      const facts: TaskStateFact[] = [];
      if (!Array.isArray(raw.facts) || raw.facts.length > this.limits.facts) return { ok: false, reason: 'invalid-snapshot' };
      for (const item of raw.facts) {
        if (!isRecord(item)) return { ok: false, reason: 'invalid-snapshot' };
        const id = takeId(item.id, 'fact');
        if (id === null || !boundedText(item.subject, 256, false) || !boundedText(item.claim, 256) ||
            !boundedText(item.source, 80, false) || !['active', 'stale', 'invalidated', 'superseded', 'conflicted'].includes(String(item.status)) ||
            typeof item.at !== 'number' || !Number.isFinite(item.at) || !boundedText(item.evidenceRef, 256)) {
          return { ok: false, reason: 'invalid-snapshot' };
        }
        facts.push({
          id,
          subject: item.subject,
          claim: item.claim,
          source: item.source,
          status: item.status as TaskStateFact['status'],
          at: item.at,
          evidenceRef: item.evidenceRef,
        });
      }

      const actions: TaskStateAction[] = [];
      if (!Array.isArray(raw.recentActions) || raw.recentActions.length > this.limits.actions) return { ok: false, reason: 'invalid-snapshot' };
      let previousActionSeq = 0;
      for (const item of raw.recentActions) {
        if (!isRecord(item) || !positiveCount(item.seq) || item.seq <= previousActionSeq ||
            !boundedText(item.kind, 64) || !boundedText(item.targetLabel, 256) ||
            !['progress', 'no_effect', 'regress', 'error'].includes(String(item.outcome)) ||
            !boundedText(item.riskTier, 32) || !(item.physicalDispatches === null || safeCount(item.physicalDispatches)) ||
            typeof item.at !== 'number' || !Number.isFinite(item.at)) return { ok: false, reason: 'invalid-snapshot' };
        previousActionSeq = item.seq;
        actions.push({
          seq: item.seq,
          kind: item.kind,
          targetLabel: item.targetLabel,
          outcome: item.outcome as TaskStateAction['outcome'],
          riskTier: item.riskTier,
          physicalDispatches: item.physicalDispatches,
          at: item.at,
        });
      }

      const events: TaskStateEvent[] = [];
      if (!Array.isArray(raw.recentEvents) || raw.recentEvents.length > this.limits.events) return { ok: false, reason: 'invalid-snapshot' };
      let previousEventSeq = 0;
      for (const item of raw.recentEvents) {
        if (!isRecord(item) || !positiveCount(item.seq) || item.seq <= previousEventSeq ||
            !boundedText(item.type, 64) || typeof item.at !== 'number' || !Number.isFinite(item.at) ||
            !safeCount(item.revision) || !boundedText(item.detail, 256)) return { ok: false, reason: 'invalid-snapshot' };
        previousEventSeq = item.seq;
        events.push({
          seq: item.seq,
          type: item.type,
          at: item.at,
          revision: item.revision,
          detail: item.detail,
        });
      }

      const stats = raw.stats;
      const counters = raw.counters;
      if (!isRecord(stats) || !isRecord(counters) || !positiveCount(counters.nextId) ||
          !positiveCount(counters.nextEventSeq) || !positiveCount(counters.nextActionSeq) ||
          counters.nextId <= maxId || counters.nextEventSeq <= previousEventSeq || counters.nextActionSeq <= previousActionSeq ||
          stats.criteria !== criteria.length || stats.constraints !== constraints.length || stats.checkpoints !== checkpoints.length ||
          stats.facts !== facts.length || stats.actions !== actions.length || stats.events !== events.length ||
          !safeCount(stats.evictedConstraints) || !safeCount(stats.evictedCheckpoints) || !safeCount(stats.evictedFacts) ||
          !safeCount(stats.evictedActions) || !safeCount(stats.evictedEvents)) return { ok: false, reason: 'invalid-snapshot' };

      const expected = options.expected;
      if (expected !== undefined) {
        if ((expected.sessionId !== undefined && expected.sessionId !== sessionId) ||
            (Object.prototype.hasOwnProperty.call(expected, 'surface') && expected.surface !== surface) ||
            (expected.goal !== undefined && expected.goal !== goal) ||
            (expected.successCriteria !== undefined &&
              (expected.successCriteria.length !== criteria.length || expected.successCriteria.some((text, index) => text !== criteria[index]?.text)))) {
          return { ok: false, reason: 'identity-mismatch' };
        }
      }

      this.sessionId = sessionId;
      this.surface = surface;
      this.goal = goal;
      this.phase = phase as GoalPhase;
      this.stepIndex = stepIndex;
      this.specRevision = specRevision;
      this.revision = revision;
      this.startedAt = startedAt;
      this.updatedAt = updatedAt;
      this.finalStatus = finalStatus as FinalStateObservation['status'] | null;
      this.criteria = criteria;
      this.constraints = constraints;
      this.checkpoints = checkpoints;
      this.facts = facts;
      this.actions = actions;
      this.events = events;
      this.nextId = counters.nextId;
      this.nextEventSeq = counters.nextEventSeq;
      this.nextActionSeq = counters.nextActionSeq;
      this.evictedConstraints = stats.evictedConstraints;
      this.evictedCheckpoints = stats.evictedCheckpoints;
      this.evictedFacts = stats.evictedFacts;
      this.evictedActions = stats.evictedActions;
      this.evictedEvents = stats.evictedEvents;
      if (typeof options.resumeAt === 'number' && Number.isFinite(options.resumeAt)) {
        this.finalStatus = null;
        this.checkpoints = [];
        this.revision++;
        this.updatedAt = options.resumeAt;
        this.event('resume', options.resumeAt, 'task state resumed');
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: 'invalid-snapshot' };
    }
  }

  reset(): void {
    this.sessionId = '_anon';
    this.surface = null;
    this.goal = '';
    this.phase = 'planning';
    this.stepIndex = 0;
    this.specRevision = null;
    this.revision = 0;
    this.startedAt = 0;
    this.updatedAt = 0;
    this.finalStatus = null;
    this.criteria = [];
    this.constraints = [];
    this.checkpoints = [];
    this.facts = [];
    this.actions = [];
    this.events = [];
    this.nextId = 1;
    this.nextEventSeq = 1;
    this.nextActionSeq = 1;
    this.evictedConstraints = 0;
    this.evictedCheckpoints = 0;
    this.evictedFacts = 0;
    this.evictedActions = 0;
    this.evictedEvents = 0;
  }

  begin(input: TaskStateBeginInput): void {
    this.reset();
    const at = this.at(input?.at);
    const spec = input?.spec && typeof input.spec === 'object' ? input.spec : { goal: '', successCriteria: [] };
    this.sessionId = clip(input?.sessionId, 128) || '_anon';
    this.surface = typeof input?.surface === 'string' && input.surface.trim() !== '' ? input.surface.trim().slice(0, 256) : null;
    this.goal = clip(spec.goal, 2000);
    this.startedAt = at;
    this.updatedAt = at;
    const seen = new Set<number>();
    for (const [index, raw] of (Array.isArray(spec.successCriteria) ? spec.successCriteria : []).entries()) {
      const text = clip(raw, 2000);
      if (text === '' || seen.has(index) || this.criteria.length >= this.limits.criteria) continue;
      seen.add(index);
      this.criteria.push({ index, text, status: 'unverified', updatedAt: at, evidenceRefs: [] });
    }
    this.revision = 1;
    this.event('begin', at, `${this.criteria.length} criteria`);
  }

  sync(input: TaskStateSyncInput): void {
    if (!input || typeof input !== 'object') return;
    const at = this.at(input.at);
    let changed = false;
    const spec = input.spec && typeof input.spec === 'object' ? input.spec : { goal: '', successCriteria: [] };
    const goal = clip(spec.goal, 2000);
    if (goal !== this.goal) {
      this.goal = goal;
      changed = true;
    }
    const rawCriteria = Array.isArray(spec.successCriteria) ? spec.successCriteria : [];
    const progressCriteria = Array.isArray(input.progress?.criteriaStatus) ? input.progress.criteriaStatus : [];
    for (let index = 0; index < Math.min(rawCriteria.length, this.limits.criteria); index++) {
      const text = clip(rawCriteria[index], 2000);
      if (text === '') continue;
      let row = this.criteria.find(item => item.index === index);
      if (!row) {
        row = { index, text, status: 'unverified', updatedAt: at, evidenceRefs: [] };
        this.criteria.push(row);
        changed = true;
      } else if (row.text !== text) {
        row.text = text;
        row.status = 'unverified';
        row.updatedAt = at;
        row.evidenceRefs = [];
        this.invalidateDerived('criterion amended');
        changed = true;
      }
      const status = progressCriteria[index]?.status;
      if ((status === 'unverified' || status === 'met' || status === 'violated') && row.status !== status) {
        row.status = status;
        row.updatedAt = at;
        changed = true;
      }
    }
    if (this.criteria.length > rawCriteria.length) {
      this.criteria = this.criteria.filter(row => row.index < rawCriteria.length);
      this.invalidateDerived('criteria removed');
      changed = true;
    }
    const phase = input.progress?.phase;
    if (phase === 'planning' || phase === 'acting' || phase === 'verifying' || phase === 'blocked' ||
        phase === 'achieved' || phase === 'failed' || phase === 'aborted') {
      if (this.phase !== phase) { this.phase = phase; changed = true; }
    }
    const stepIndex = Math.max(0, Math.floor(finite(input.progress?.stepIndex, this.stepIndex)));
    if (stepIndex !== this.stepIndex) { this.stepIndex = stepIndex; changed = true; }
    const specRevision = typeof input.specRevision === 'string' ? input.specRevision.slice(0, 256) : null;
    if (specRevision !== this.specRevision) {
      this.specRevision = specRevision;
      changed = true;
    }
    if (changed) {
      this.revision++;
      this.updatedAt = at;
      this.event('sync', at, `phase=${this.phase};criteria=${this.criteria.length}`);
    }
  }

  private invalidateDerived(reason: string): void {
    for (const fact of this.facts) if (fact.status === 'active') fact.status = 'stale';
    for (const checkpoint of this.checkpoints) if (checkpoint.status !== 'pending') checkpoint.status = 'pending';
    this.event('invalidate-derived', this.updatedAt, reason);
  }

  private upsertConstraint(key: string, text: string, source: string, at: number): void {
    const normalizedKey = clip(key, 256) || this.id('constraint');
    for (const row of this.constraints) {
      if (row.key === normalizedKey && (row.status === 'active' || row.status === 'stale')) row.status = 'superseded';
    }
    this.constraints.push({
      id: this.id('constraint'),
      key: normalizedKey,
      text: clip(text, 1000),
      source: clip(source, 80) || 'unknown',
      status: 'active',
      at,
    });
    while (this.constraints.length > this.limits.constraints) {
      this.constraints.shift();
      this.evictedConstraints++;
    }
  }

  private upsertFact(subject: string, claim: string, source: string, evidenceRef: string, at: number): void {
    const normalizedSubject = clip(subject, 256);
    if (normalizedSubject === '') return;
    for (const row of this.facts) {
      if (row.subject === normalizedSubject && (row.status === 'active' || row.status === 'stale')) row.status = 'superseded';
    }
    this.facts.push({
      id: this.id('fact'),
      subject: normalizedSubject,
      claim: clip(claim, 256),
      source: clip(source, 80) || 'unknown',
      status: 'active',
      at,
      evidenceRef: clip(evidenceRef, 256),
    });
    while (this.facts.length > this.limits.facts) {
      this.facts.shift();
      this.evictedFacts++;
    }
  }

  applySemanticUpdate(update: TaskSemanticUpdate): void {
    if (!update || typeof update !== 'object') return;
    const at = this.at(update.receivedAt);
    this.upsertConstraint(`semantic:${clip(update.id, 128)}`, update.text, update.source, at);
    for (const amendment of Array.isArray(update.amendments) ? update.amendments : []) {
      if (!Number.isInteger(amendment.index) || amendment.index < 0) continue;
      const row = this.criteria.find(item => item.index === amendment.index);
      if (!row) continue;
      row.text = clip(amendment.to, 2000);
      row.status = 'unverified';
      row.updatedAt = at;
      row.evidenceRefs = [];
    }
    for (const index of Array.isArray(update.invalidate) ? update.invalidate : []) {
      if (!Number.isInteger(index) || index < 0) continue;
      const row = this.criteria.find(item => item.index === index);
      if (!row) continue;
      row.status = 'unverified';
      row.updatedAt = at;
      row.evidenceRefs = [];
    }
    this.invalidateDerived('semantic update');
    this.revision++;
    this.updatedAt = at;
    this.event('semantic-update', at, `${clip(update.source, 80)}:${clip(update.id, 128)}`);
  }

  recordStep(input: TaskStateStepInput): void {
    if (!input || !input.action || typeof input.action !== 'object') return;
    const outcomes = new Set<StepOutcome>(['progress', 'no_effect', 'regress', 'error']);
    if (!outcomes.has(input.outcome)) return;
    const at = this.at(input.at);
    const kind = clip(input.action.kind, 64) || 'unknown';
    const targetLabel = clip(input.action.target?.label, 256);
    const physicalDispatches = typeof input.physicalDispatches === 'number' && Number.isFinite(input.physicalDispatches)
      ? Math.max(0, Math.floor(input.physicalDispatches))
      : null;
    this.actions.push({
      seq: this.nextActionSeq++,
      kind,
      targetLabel,
      outcome: input.outcome,
      riskTier: clip(input.action.riskTier, 32) || 'unknown',
      physicalDispatches,
      at,
    });
    while (this.actions.length > this.limits.actions) {
      this.actions.shift();
      this.evictedActions++;
    }
    if (input.outcome !== 'progress') {
      this.upsertFact(`action:${kind}:${targetLabel || '-'}`, input.outcome, 'system', `step:${this.nextActionSeq - 1}`, at);
    }
    this.revision++;
    this.updatedAt = at;
    this.event('step', at, `${kind}:${input.outcome}`);
  }

  recordFinalState(observation: FinalStateObservation): void {
    if (!observation || typeof observation !== 'object') return;
    const statuses = new Set<FinalStateObservation['status']>(['pass', 'fail', 'unavailable', 'error']);
    if (!statuses.has(observation.status)) return;
    const at = this.at();
    this.finalStatus = observation.status;
    this.checkpoints = [];
    for (const check of Array.isArray(observation.checkpoints) ? observation.checkpoints : []) {
      if (!check || !Number.isInteger(check.index) || check.index < 0) continue;
      const status: TaskCheckpointStatus = check.status === 'pass' || check.status === 'fail' || check.status === 'error'
        ? check.status
        : 'pending';
      this.checkpoints.push({
        id: this.id('checkpoint'),
        index: check.index,
        kind: clip(check.kind, 128) || 'unknown',
        status,
        at,
        evidenceLength: typeof check.evidence === 'string' ? check.evidence.length : 0,
      });
      if (this.checkpoints.length >= this.limits.checkpoints) break;
    }
    this.revision++;
    this.updatedAt = at;
    this.event('final-state', at, observation.status);
  }

  pending(): TaskStatePending {
    return {
      revision: this.revision,
      unmetCriteria: this.criteria.filter(row => row.status !== 'met').map(row => row.text),
      activeConstraints: this.constraints.filter(row => row.status === 'active').map(row => row.text),
      staleFacts: this.facts.filter(row => row.status === 'stale' || row.status === 'conflicted').length,
      pendingCheckpoints: this.checkpoints.filter(row => row.status === 'pending').length,
    };
  }

  snapshot(): TaskStateSnapshot {
    return {
      sessionId: this.sessionId,
      surface: this.surface,
      goal: this.goal,
      phase: this.phase,
      stepIndex: this.stepIndex,
      specRevision: this.specRevision,
      revision: this.revision,
      startedAt: this.startedAt,
      updatedAt: this.updatedAt,
      finalStatus: this.finalStatus,
      criteria: this.criteria.map(copyCriterion),
      constraints: this.constraints.map(copyConstraint),
      checkpoints: this.checkpoints.map(copyCheckpoint),
      facts: this.facts.map(copyFact),
      recentActions: this.actions.map(copyAction),
      recentEvents: this.events.map(copyEvent),
      counters: {
        nextId: this.nextId,
        nextEventSeq: this.nextEventSeq,
        nextActionSeq: this.nextActionSeq,
      },
      stats: {
        criteria: this.criteria.length,
        constraints: this.constraints.length,
        checkpoints: this.checkpoints.length,
        facts: this.facts.length,
        actions: this.actions.length,
        events: this.events.length,
        evictedConstraints: this.evictedConstraints,
        evictedCheckpoints: this.evictedCheckpoints,
        evictedFacts: this.evictedFacts,
        evictedActions: this.evictedActions,
        evictedEvents: this.evictedEvents,
      },
    };
  }
}
