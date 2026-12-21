# Long-horizon dynamic-update wizard A/B

## Scope

This probe runs a real Windows three-stage native Win32 wizard through production `buildAllTools → autonomous_run`:

1. `NAME`: enter `ALPHA`, click `NEXT NAME`.
2. `AMOUNT`: enter `100`, click `NEXT AMOUNT`.
3. `REVIEW`: inspect `NAME=ALPHA` / `AMOUNT=100`, click `SAVE REPORT`.

After the fixture reaches stage 2, the host injects one authorized semantic update:

- amend criterion 0 from `ENTER "ALPHA" NAME` to `ENTER "BETA" NAME`;
- invalidate criterion 1 (`CLICK NEXT NAME`) so the completed transition must be repeated.

The candidate arm enables the default-off production `autonomyWorkflowStageRecovery` policy decorator. It consumes the explicit Workflow Stage Graph summary and host-declared `recoveryActions`, returns to the invalidated `NAME` stage, replaces `ALPHA` with `BETA`, repeats `NEXT NAME`, reconfirms `AMOUNT`, and saves. The baseline arm keeps the built-in policy and saves the stale `ALPHA` value; the independent final-state observer rejects that result.

Both arms use the same UIA click guard, production perception, real GLM grounding/scene VLM, host-provided stage plan, semantic-update port, and independent Win32/file final-state observer. No `groundVlm` is injected; the VLM client is injected only for request accounting and replay. No benchmark-only stage-aware policy is used.

## Result

Three consecutive formal runs passed all acceptance checks:

| Metric | baseline | stage-aware |
| --- | ---: | ---: |
| Success | 0/3 | 3/3 |
| Average steps | 8 | 8 |
| Average VLM requests | 4.33 | 8 |
| Average logical tokens | 894.67 | 1355.33 |
| Semantic update observed | 3/3 | 3/3 |
| Stale stage recovered | 0/3 | 3/3 |
| Repeated completed stage | 0/3 | 0/3 |
| Independent final-state pass | 0/3 | 3/3 |
| Cleanup pass | 3/3 | 3/3 |

The stage-aware trajectory is deterministic in all three runs:

`type:NAME → click:NEXT NAME → click:BACK → type:NAME(BETA) → click:NEXT NAME → type:AMOUNT → click:NEXT AMOUNT → click:SAVE REPORT`

The baseline reaches `SAVE REPORT` with `NAME=ALPHA`, then fails the independent final-state check and continues with no-effect recovery attempts. Its step count is therefore not evidence of stronger task performance.

The independent candidate result file is exactly:

```json
{
  "name": "BETA",
  "amount": "100",
  "saved": true
}
```

SHA-256: `0ab8f2b58f59dfd3429ada34538987f672f1006fc37ecbeb4815ae2252985336`.

## Request and replay evidence

- Real canonical GLM network requests: **37**.
- Logical requests: **37**; cache hits: **0**.
- Prompt / completion tokens: **18,443 / 4,545**.
- Evidence digest: `928e5d4c48d7b6eaf54fa15b5fbc7601069d5889768c19c403060d20962aebb7`.
- Zero-network replay: `requestCount=0`, `replayMatches=true`, same digest.
- Replay uses ordered saved requests, verifies prompt SHA-256 and image dimensions, and reuses saved request metadata so fixture title/caret pixel differences cannot fabricate a match.
- A deterministic 10ms logical clock is injected into the autonomy stack so scene-cache TTL behavior is identical in real and replay runs.

## Safety and cleanup

- Only the unique temporary native fixture window is targeted.
- The fixture writes its own Win32 state and result file; the observer does not trust agent self-report.
- `SAVE REPORT` is classified as `sensitive`; both arms explicitly use the same `benign,sensitive` autonomous whitelist. This is a shared benchmark authorization, not a recovery-policy bypass.
- The recovery decorator still passes through constitution, approval, freshness, surface, Action Spine, compensation, verifier, and independent final-state gates.
- External fetch is restricted to the canonical GLM endpoint; fixture traffic is local.
- Every run reports `fixtureExited=true`, `residualFixtureWindows=0`, `backendStopped=true`, `fetchRestored=true`, and `tempRemoved=true`.

## Boundary

This is a controlled real-screen, real-VLM, production-autonomy A/B for one long-horizon dynamic-update pattern. It is not Desktop Host model E2E, cross-platform validation, broad real-task determinism, comparative best-in-world evidence, or completion of the top-level goal. The result supports the production Workflow Stage Recovery decorator on this fixture; it does not prove that enabling Workflow Stages without the recovery decorator changes the built-in policy.

Machine-readable evidence: [summary.json](summary.json), [runs.json](runs.json), [details.json](details.json), [raw-replies.json](raw-replies.json), [summary-replay.json](summary-replay.json), [runs-replay.json](runs-replay.json), [details-replay.json](details-replay.json).
