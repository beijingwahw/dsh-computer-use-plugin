# MCP Hybrid Model Synthetic A/B — v2

## Scope

This directory is the authoritative **hybrid-v2** campaign. It uses real `glm-4v-flash`, synthetic `WorldSnapshot`, the full autonomy loop, and a real local MCP stdio child. The GUI-only arm uses deterministic host-simulated clicks; no physical desktop input is performed.

The earlier [v1 negative result](../mcp-hybrid-model-synthetic-ab/README.md) is preserved unchanged. v2 is a separately evaluated candidate, not a rewrite of v1 evidence.

## Candidate Changes

- `hybrid-v2` prompt retains nested MCP `payload.arguments` in history and requires numeric delta computation from the current observation and goal.
- Host-derived `observationDigest` binds MCP invocation identity to the current surface/snapshot/session/lifecycle. Same-observation replay remains denied; state-forward repeats are distinct.
- The destructive-word `reset` case is replaced by benign `zero` semantics (`ZERO` / `fixture.zero`).
- MCP argument accuracy advances simulated state only for verified, successful dispatches; denied calls cannot mutate the evaluation state.

## Matrix

- 3 cases × 2 arms × 3 runs = **18 rows**
- Cases: `count-to-2`, `count-to-3`, `zero-then-count-to-2`
- Arms: `gui-model`, `hybrid-model`
- Model requests: **17** canonical requests; `remoteFetchAttempts=[]`

## Result

| metric | gui-model | hybrid-model |
| --- | ---: | ---: |
| achieved | **6/9** | **9/9** |
| average steps | 4.33 | **1.33** |
| average requests | 4.33 | **1.33** |
| average tokens | 3470.33 | **1323.67** |
| average latency | 9158ms | **3229.67ms** |
| tokens / success | 5205.5 | **1323.67** |
| latency / success | 13737ms | **3229.67ms** |
| MCP calls | 0 | 12 |
| MCP selection rate | 0 | **1.0** |
| MCP argument accuracy | n/a | **1.0** |
| denied / escalated | 0 / 0 | **0 / 0** |
| unknown dispatch | 0 | **0** |
| final-state passes | 6 | **9** |
| cleanup passes | 9 | **9** |

The GUI-only arm completed both count-only cases but repeatedly chose `ZERO` in the zero-then-count case, reached count 0, and aborted at the 8-step cap. The hybrid arm chose `fixture.zero` followed by the exact `increment_by(2)` in all three runs.

Assessment: **PASS**, `promotionReady=true`, `benefit=model-driven-hybrid-net-benefit`, `comparativeBestInWorldEvidence=false`, `topLevelGoalComplete=false`.

## Digests

- Evidence: `2a6a940b2e3abc52b48c71f1a4cf2dd983a3c15066b85f16977c3731e7324637`
- Replay: `f59bb46c1cb5ba8cd4ab71e1d497e8ba8e161e3a834cd203f86aa8c0f3a6028c`

Offline and ordered zero-network replay both preserve `status=PASS`, `modelRequestCount=0`, and `replayMatches=true`.

## Reproduce

```bash
node bench/probe-mcp-hybrid-model-ab.mjs --schema v2 --runs 3 --model glm-4v-flash --out-dir bench/evidence/mcp-hybrid-model-synthetic-ab-v2
node bench/probe-mcp-hybrid-model-ab.mjs --schema v2 --offline-only --out-dir bench/evidence/mcp-hybrid-model-synthetic-ab-v2
node bench/probe-mcp-hybrid-model-ab.mjs --schema v2 --replay-only --out-dir bench/evidence/mcp-hybrid-model-synthetic-ab-v2
```

## Boundaries

This evidence covers one model, one prompt/catalog candidate, synthetic snapshots, host-simulated GUI clicks, and one local MCP fixture. It does **not** prove physical GUI execution, external MCP server interoperability, Desktop Host end-to-end behavior, cross-platform behavior, broad generalization, comparative best, SOTA, or top-level goal completion. Production model policy remains explicitly opt-in and is not auto-enabled.
