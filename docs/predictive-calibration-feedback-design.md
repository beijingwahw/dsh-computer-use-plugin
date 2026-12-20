# Predictive Calibration Feedback

## Purpose

The Predictive Outcome Ledger records whether model-backed planner transitions matched the next fresh frame. This increment adds an optional feedback path that uses those observed outcomes to calibrate the Predictive Planner's world-model weight on subsequent decisions.

The feedback is **default-off**, bounded, deterministic, and secret-safe. It only reweights policy-produced candidates; it never invents actions, executes tools, or bypasses constitution, approval, freshness, surface, lifecycle, tutorial, verifier, or final-state gates.

## Signal

`derivePredictiveCalibrationFeedback(summary)` consumes a `PredictiveOutcomeSummary` and returns:

- `version: 1`;
- `secretSafe: true`;
- observed sample count;
- match rate and mean Brier score;
- a reliability value in `[0,1]`;
- an `applied` flag;
- a closed reason code: `insufficient-observations`, `calibrated`, `mixed`, or `degraded`.

Cold start is neutral: fewer than four observed predictions produce `reliability = 1` and `applied = false`.

With enough samples, the raw reliability is `matchRate * (1 - meanBrierScore)`. Shrinkage prevents a small sample from becoming overconfident:

`confidence = observed / (observed + 4)`

`reliability = 1 - confidence * (1 - rawReliability)`

Thus four perfectly calibrated observations still retain meaningful prior weight, while persistent misses or high Brier scores progressively dampen the world-model contribution. Reliability is rounded to six decimals and clamped to `[0,1]`.

## Planner consumption

`PredictivePlannerRequest.calibration` optionally carries the feedback. The planner validates the structure and uses `reliability` only when `applied === true`:

`modelAdjustment = modelWeight * reliability * (probability - 0.5)`

Missing, malformed, cold-start, or non-applied feedback is neutral and preserves the historical planner path. The applied feedback is attached to the planner result and prediction evidence as a secret-safe audit object.

## Safety boundaries

- Feedback never changes the candidate set or action signatures.
- Feedback never turns a prediction into a fact, receipt, criterion proof, or completion evidence.
- Feedback never restores authority, approval, leases, or completion rights.
- A degraded world model is damped, not inverted into a new policy.
- All ledger/planner/feedback failures are fail-soft and preserve the existing policy action.
- The feature is useful only with real paired A/B evidence; internal calibration is not OSWorld 2.0 / OS-Omni / cross-platform SOTA proof.

## Configuration

- `autonomyPredictiveCalibrationFeedback`: default `false`.
- The stack activates it only when `autonomyPredictivePlanner` and `autonomyPredictiveOutcome` are both present.
- Explicit injection wins over config construction.
- `autonomous_run` output does not add a new top-level field; the applied calibration is carried inside prediction evidence and the planner audit.
