# CLI stdio paired A/B evidence

This directory contains the authoritative real Windows local-process campaign for the default-off CLI execution channel.

## Command

```bash
node bench/probe-mcp-cli-stdio-ab.mjs --runs 3 --out-dir bench/evidence/cli-stdio-paired-ab
```

## Matrix and result

- 10 scenarios × 2 arms × 3 runs = **60 rows**.
- `legacy`: direct `CliStdioTransport`, **30/30** expected outcomes.
- `contracted`: `CliInvocationAdapter` + exact tool policy + independent state-file observer, **30/30** expected outcomes.
- Contracted policy/approval/surface/session/lifecycle blocks: **15/15 zero dispatch**.
- Independent `verified`: **6/6**.
- Tool errors: **3/3 failed**.
- Timeout and malformed-observer cases: **6/6 unknown/unverified**.
- Unique deterministic invocation identities: **60/60**.
- No retry or restart: spawn/invocation/process-exit counts equal dispatch counts.
- Secret-safe rows: **60/60**; raw CLI stdout/stderr and launch paths are absent from evidence.
- Cleanup: **60/60** child exited, transport closed, temp removed.
- `networkRequests=0`, `requestCount=0`.

## Digests

- Evidence: `a4c51a470cea189ff562772f37724c8dab9e707b6f4adeeb37e404308f1895d3`
- Replay: `033d05796408bdf3ec22d8033e7e50a0bbaee6426b5e9a72cc35a1c54fd5bc27`

## Offline and replay

```bash
node bench/probe-mcp-cli-stdio-ab.mjs --offline-only --out-dir bench/evidence/cli-stdio-paired-ab
node bench/probe-mcp-cli-stdio-ab.mjs --replay-only --out-dir bench/evidence/cli-stdio-paired-ab
```

Both preserve `status=PASS`, `modelRequestCount=0` / `requestCount=0`; ordered replay reports `replayMatches=true`.

## Scope

This is controlled real-Windows local-process mechanism evidence. It does not prove model-driven CLI routing, external server interoperability, cross-platform behavior, broad task generalization, comparative best, SOTA, or top-level goal completion. Production CLI execution remains default-off and requires explicit host injection.
