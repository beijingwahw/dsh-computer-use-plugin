# Isolated Behavior Narrative Judge Design

## Goal

Add the comparison stage of Agent S3 / *Scaling Agents for Computer Use* without copying its unsafe assumption that multiple rollouts may share a live desktop. The judge compares already-produced, secret-safe `BehaviorNarrative` objects and returns a **relative preference only**. It never declares task success, authorizes an action, restores state, or performs computer use.

## Public API

```ts
interface BehaviorNarrativeCandidate {
  id: string;
  narrative: BehaviorNarrative;
}

interface BehaviorNarrativeJudgeRequest {
  version: 1;
  goal: string;
  candidates: Array<{
    id: string;
    digest: string;
    phase: string;
    steps: number;
    durationMs: number;
    retainedSteps: number;
    truncated: boolean;
    stepsOmitted: number;
    actions: BehaviorNarrativeStep[];
    actionsOmitted: number;
    failures: BehaviorNarrativeFailure[];
    actionCounts: BehaviorNarrative['actionCounts'];
    finalState: BehaviorNarrative['finalState'];
  }>;
  rules: {
    compareOnly: true;
    successAuthority: 'independent-final-state-only';
    liveDesktopConcurrency: false;
  };
}

interface BehaviorNarrativeJudgePort {
  judge(
    request: BehaviorNarrativeJudgeRequest,
    options?: { signal?: AbortSignal },
  ): unknown | Promise<unknown>;
}

interface BehaviorNarrativeJudgment {
  version: 1;
  goal: string;
  winnerId: string;
  confidence: number;
  scores: Array<{ id: string; score: number }>;
  reasonCodes: string[];
  concerns: string[];
  candidateDigests: Array<{ id: string; digest: string }>;
  successDeclared: false;
  authority: 'relative-preference-only';
  digest: string;
}
```

`judgeBehaviorNarratives(candidates, judge, options?)` validates all inputs, builds a bounded request, invokes the injected judge with a timeout, validates the response, and returns a deterministic secret-safe judgment or `null`.

## Candidate validation and bounds

- 2–8 candidates; candidate IDs are unique, trimmed, control-free, and at most 64 characters.
- Every narrative must pass `verifyBehaviorNarrative`, including structural checks and SHA-256 digest verification.
- All candidates must have the same goal.
- Request actions are capped at 64 per candidate, failures at 32, checkpoints at 64, and action-count rows at 64. Omitted counts are explicit.
- Extra fields on candidates, narratives, or judge responses are ignored and never copied to output.
- Typed text, payloads, notes, screenshots, raw final-state evidence, and approval tokens are not part of the narrative contract and cannot enter the request.

## Judge response contract

The judge must return:

- `version: 1`;
- a `winnerId` matching one candidate;
- finite `confidence` in `[0,1]`;
- exactly one finite `score` in `[0,1]` per candidate, with unique IDs;
- 1–8 unique `reasonCodes` from a closed allowlist.

The winner must have a score at least as high as every other candidate. Free-form rationales are rejected, preventing secret leakage and nondeterministic prose from entering audit output.

Allowed reason codes:

`more-observed-progress`, `fewer-failures`, `better-final-state`, `lower-risk`, `lower-cost`, `more-verified-dispatches`, `tie`.

## Deterministic concerns

Concerns are derived from narratives, not trusted from the judge:

- `has-error`, `has-regression`;
- `dispatch-unverified`;
- `reported-progress-no-frame-change`, `reported-progress-unverified`;
- `final-state-fail`, `final-state-error`, `no-final-state`;
- `truncated-trajectory`.

Concern order is fixed and code-point sorted.

## Failure and safety boundary

- Missing/malformed candidates, digest mismatch, goal mismatch, invalid judge output, judge exceptions, and timeouts return `null`.
- Default timeout is 5 seconds, bounded to 1–30 seconds. The judge receives an `AbortSignal`; a non-cooperative judge is abandoned at the deadline.
- The result always contains `successDeclared: false` and `authority: 'relative-preference-only'`.
- No production loop calls this API automatically. Hosts may use it only after producing isolated rollouts; real desktops remain serial.
- The judgment digest covers candidate digests, scores, reasons, concerns, goal, and winner, but not free-form text.

## Evidence boundary

Focused tests prove candidate/judge validation, determinism, secret safety, bounds, timeout/failure behavior, and published-dist imports. They do not prove judge quality, best-of-N task gains, or SOTA. Real paired A/B with isolated environments remains required before any automatic selection policy.
