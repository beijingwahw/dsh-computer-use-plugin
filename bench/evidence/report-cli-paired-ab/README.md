# Real report-file CLI paired A/B — PASS

This directory is the authoritative deterministic real-process campaign for the host-trusted report-file CLI channel. It uses unique temporary report/state files and real Windows child processes; it does not run a model or physical GUI.

- Command: `node bench/probe-report-cli-ab.mjs --runs 3 --out-dir bench/evidence/report-cli-paired-ab`
- Rows: **60** = 10 scenarios × 2 arms × 3 runs.
- Legacy: **30/30** expected outcomes.
- Contracted: **30/30** expected outcomes.
- Policy/approval/binding blocks: **9/9 zero dispatch**.
- Independent verified: **12/12**.
- Tool errors: **3/3 failed**.
- Timeout/malformed observer: **6/6 unknown/unverified**.
- Idempotent no-op: **3/3** with unchanged file SHA-256 and verified receipt.
- Zero retry/restart, zero network, zero model requests.
- Secret-safe and cleanup: **60/60** rows pass.
- Evidence digest: `58e4067fe29d6a16ef0cb9c5c0e456801c04f5e60f0c395d8aaecfbb192c3588`.
- Replay digest: `a65f1ece571b12ae9a4500c73208c963883e6da060b981e4946d8fe2ba2f884d`.
- Offline and ordered zero-network replay: **PASS**, `requestCount=0`, `replayMatches=true`.

## Scenarios

`allowed-normalize`, `allowed-set-status`, `tool-not-allowed`, `approval-required`, `binding-mismatch`, `tool-error`, `timeout`, `observer-malformed`, `secret-result`, `idempotent-noop`.

The binding-mismatch scenario rotates through surface, session and lifecycle mismatch across the three runs. File truth includes exact bytes/SHA-256, normalized-text digest, revision, last tool/source and ordered events. Raw report text, command lines, cwd, stdout/stderr and secret markers are excluded from public evidence.

## Boundaries

This evidence proves deterministic policy, receipt, file-truth, idempotence and cleanup mechanisms on one controlled local report-file fixture. It does not prove model-driven routing, physical Notepad/Edge workflow, external server interoperability, cross-platform behavior, broad generalization, comparative best, SOTA, or top-level goal completion.
