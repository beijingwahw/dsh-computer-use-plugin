# Predictive Outcome Reconciliation & Calibration

## Purpose

The Predictive Planner can rank policy-produced candidates with world-model priors, and the Predictive Residual Bridge can spend those priors on the next active-perception pass. Neither mechanism records whether the predicted screen transition actually occurred. This increment adds a default-off, bounded, secret-safe **Predictive Outcome Ledger** that reconciles one model-backed chosen transition with the next fresh perception and the real dispatch receipt.

The ledger is an observation sidecar. It never changes action selection, constitution/approval/freshness/surface/lifecycle gates, verifier decisions, final-state observations, or completion rights.

## Contract

### Arming

- Only the first step of the chosen planner path is eligible.
- The step must be `modelBacked === true` and its action must be the action that actually reaches `executeStep`.
- The ledger is armed only after execution returns, using the real `physicalDispatches` receipt. A missing/zero receipt is recorded as `not-dispatched`; a thrown executor is not armed.
- The pending candidate is single-slot. A replaced, blocked, stale, tutorial-denied, or semantically invalidated action never arms the ledger.
- Run start and run end clear pending state. `finish()` settles an unresolved dispatched prediction as `unobserved`.

### Settlement

- Settlement happens only in the full-perception path (`perceiveAndSettle`), never on a synthesized perception-gate skip frame.
- The actual screen type is derived with the same `quantizedScreenTypeOf()` dialect as the planner/residual bridge.
- A missing actual fingerprint becomes `invalid-observation`; it is never coerced into a match or mismatch.
- `matched` and `mismatched` produce a Brier score `(p - y)^2`, where `y=1` for a match and `y=0` for a mismatch.
- `not-dispatched`, `unobserved`, and `invalid-observation` are excluded from calibration denominators.

### Calibration summary

The public summary contains only:

- counts by closed status and pending/evicted totals;
- observed count, match rate, and mean Brier score;
- five fixed probability bins with count, mean predicted probability, and observed match rate;
- recent records projected to digests, status, probability, Brier score, dispatch count, and latency;
- a deterministic SHA-256 digest over the canonical summary payload.

It never exposes raw action signatures, target labels, typed text, payloads, file paths, screenshots, notes, approval tokens, or raw final-state evidence.

### Evidence Graph projection

When an Evidence Graph is present, each closed record may produce a `prediction-outcome` node containing only the same secret-safe projection. The node is derived from the prediction node and, when available, the fresh observation node. A match uses `supports`; a mismatch uses `refines` rather than `contradicts`, so expected forecast error does not manufacture an unresolved evidence conflict or trip the trajectory trust gate.

The graph node is observational only. It is not a verified fact, action receipt, criterion proof, or completion oracle.

## Bounds & determinism

- Maximum 256 records per ledger instance; oldest records are evicted first.
- Maximum one pending prediction.
- Probability is clamped to `[0,1]`; model evidence and conflicts are bounded.
- Record IDs and digest are deterministic for a given reset/arm/settle sequence.
- All ordering uses code-point comparison, not host locale.
- Malformed input fails soft to `null` or an explicit invalid status; ledger failures never block the autonomy loop.

## Configuration

- `autonomyPredictiveOutcome`: default `false`.
- The stack constructs the ledger only when the flag is enabled and a predictive planner is present.
- Explicit injection wins over config construction.
- `autonomous_run` adds `predictive_outcome` only when the ledger is active.

## Evidence boundary

This ledger measures internal forecast calibration on the project's own controlled runs. It does not prove OSWorld 2.0 / OS-Omni / cross-platform SOTA, does not validate the world model's causal semantics, and does not replace real paired A/B evaluation. A high match rate can reflect an easy or coarse screen-type dialect; the summary must be interpreted with hit rate, IoU, token cost, latency, and failure-mode evidence.
