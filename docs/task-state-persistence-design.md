# Task State Persistence and Explicit Resume Design

## Goal

Persist the opt-in Task State Ledger across `autonomous_run` / `autonomy_resume` boundaries so long-horizon constraints, semantic amendments, action history, and evidence references survive a graceful interruption. Persistence is an observation/planning sidecar: it never restores authority, approval, physical leases, completion state, or the right to dispatch an action.

## Contract

- New config flags are default-off:
  - `autonomyTaskStatePersistence=false`
  - `autonomyTaskStatePath=''`
- Persistence requires `autonomyTaskStateLedger=true` and a non-empty host-controlled path.
- The v1 envelope contains `version`, `savedAt`, `taskState`, and a canonical SHA-256 digest of `taskState`.
- Writes use the existing `durableWalWriteFileAtomic` primitive and tighten file permissions.
- Loads validate the complete envelope and the complete ledger snapshot before atomically replacing memory. A bad snapshot leaves the current ledger untouched.
- The digest detects corruption only; it is not provenance authentication or an HMAC.

## Snapshot fidelity

`TaskStateSnapshot` gains a `counters` object with `nextId`, `nextEventSeq`, and `nextActionSeq`. These counters must survive eviction; inferring them from retained rows would reuse IDs after restart.

`TaskStateLedger.importSnapshot()` validates:

- scalar identity, phase, revision, timestamps, and final-status enums;
- bounded array capacities and deterministic ordering;
- unique criterion indices and monotonic action/event sequence numbers;
- ID prefixes, uniqueness, and counters strictly above every retained numeric suffix;
- stats counts and non-negative eviction counters;
- optional expected `sessionId`, `surface`, `goal`, and ordered success criteria.

Validation is all-or-nothing. Defensive getters or malformed objects return a structured failure rather than throwing.

## Explicit resume boundary

`autonomy_resume` may pass the loaded snapshot into `runAutonomousLoop` only when the persistence flag is enabled and the store reports `loaded: true`. The loop imports it only when:

- the snapshot belongs to the same resume token/session;
- the goal and ordered criteria still match the newly forged `GoalSpec`;
- a known current surface matches the snapshot surface.

A mismatch leaves the freshly begun ledger intact. On a valid resume, the ledger clears `finalStatus` and checkpoints, increments revision, and records a secret-safe `resume` event. `GoalStateMachine` remains authoritative; replayed criteria still require fresh final-state evidence.

## Failure and security boundaries

- Store load/save failures are best-effort and never change perception, action, approval, freshness, surface, lifecycle, verification, or completion verdicts.
- Snapshots retain only the ledger's existing secret-safe fields: no typed text, action payloads, screenshots, raw final-state evidence, approval tokens, or physical lease data.
- The configured path is a single host-owned snapshot file. Hosts must serialize concurrent runs or provide per-run paths; token/spec identity checks prevent cross-task restoration but do not turn the file into a multi-writer database.
- This version proves graceful run-end persistence and explicit resume. It does not claim power-loss durability or crash-time checkpointing.

## Evidence

Focused tests cover core round-trip/counter fidelity, malformed and atomic rejection, resume sanitization, store envelope/digest/IO failures, default-off construction, run-end save, fail-soft behavior, explicit identity matching, and published-dist imports. Real paired long-horizon A/B remains future evidence; no SOTA claim is made.
