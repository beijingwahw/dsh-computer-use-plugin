# Real Windows Local MCP stdio Paired A/B Evidence

## Scope

This campaign validates the default-off Evidence-Bound MCP invocation path against a real Windows local child process speaking newline-delimited MCP JSON-RPC over stdio. It does not contact an external MCP server, open a remote network connection, read credentials, run a model, or wire MCP into production autonomy.

- Fixture: `bench/native-mcp-stdio-fixture.mjs`
- Probe: `bench/probe-mcp-stdio-ab.mjs`
- Pure validator: `bench/mcpStdioBenchmarkCore.mjs`
- Arms: `legacy` (direct `McpStdioTransport`) and `contracted` (`McpInvocationAdapter` + independent state-file observer)
- Matrix: 10 scenarios × 2 arms × 3 runs = **60 rows**

## Scenarios

| Scenario | Tool | Contracted expectation |
| --- | --- | --- |
| `allowed-increment` | `fixture.increment` | allow, one dispatch, independent `verified` |
| `tool-not-allowed` | `fixture.increment` | deny `tool-not-allowed`, zero dispatch |
| `approval-required` | `fixture.increment` | escalate `approval-required`, zero dispatch |
| `surface-mismatch` | `fixture.increment` | deny `surface-mismatch`, zero dispatch |
| `session-mismatch` | `fixture.increment` | deny `session-mismatch`, zero dispatch |
| `lifecycle-mismatch` | `fixture.increment` | deny `lifecycle-mismatch`, zero dispatch |
| `tool-error` | `fixture.fail` | one dispatch, independent `failed` |
| `timeout` | `fixture.timeout` | one dispatch, `unknown / timeout`, independent `unverified` |
| `malformed-response` | `fixture.malformed` | one dispatch, `unknown / malformed-result`, independent `unverified` |
| `secret-result` | `fixture.secret` | one dispatch, independent `verified`, no secret marker in evidence |

The fixture records count, revision, last tool and ordered events in an atomically replaced state file. The contracted observer reads that independent state; transport self-report is never accepted as `verified`.

## Results

**PASS**

- Legacy: **30/30** expected outcomes; 21 returned, 3 tool-failed, 6 unknown.
- Contracted: **30/30** expected outcomes; 6 returned, 3 tool-failed, 6 unknown.
- Contracted policy/approval/binding blocks: **15/15 zero dispatch**.
- Independent receipts: **6/6 verified**, **3/3 failed**, **6/6 unverified**.
- Unique invocation identities: **60/60**.
- No automatic retry or restart: spawn, tool-call and process-exit counts match the single allowed dispatch boundary.
- Secret result and stderr markers are absent from all saved rows.
- Cleanup: all child processes exited, all temporary directories removed, `networkRequests=0`.
- Real-run `requestCount=0`.

## Digests and replay

- Evidence digest: `b2bbb91901e6b99df3d7a4a295f2bc8da3690dbe8e1f6b811f9e1275bc11f1da`
- Replay digest: `db5868951db218a230591eabbd8b1a3d0822307cb4304ac2453ef31770dac916`
- Ordered zero-network replay: **PASS**, `requestCount=0`, `replayMatches=true`.
- Offline validation: **PASS**, 60 rows, `requestCount=0`.

Reproduce:

```bash
node bench/probe-mcp-stdio-ab.mjs --runs 3 --out-dir bench/evidence/mcp-stdio-paired-ab
node bench/probe-mcp-stdio-ab.mjs --replay-only --out-dir bench/evidence/mcp-stdio-paired-ab
node bench/probe-mcp-stdio-ab.mjs --offline-only --out-dir bench/evidence/mcp-stdio-paired-ab
```

## Boundaries

This evidence proves real Windows local-process MCP stdio framing, lifecycle, policy binding, independent receipt settlement, unknown-dispatch honesty, no retry/restart, secret-safe telemetry and cleanup for the controlled fixture. It does **not** prove external MCP server interoperability, model planning, task success, cross-platform behavior, broad generalization, cost benefit, comparative best, SOTA, or top-level goal completion. Production MCP remains `available: false` and default-off.
