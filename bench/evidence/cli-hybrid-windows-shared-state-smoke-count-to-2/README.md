# GUI/CLI Windows hybrid smoke — count-to-2

Real Windows physical GUI + real GLM `glm-4v-flash` + local CLI child-process smoke.

## Command

```bash
node bench/probe-cli-hybrid-windows-ab.mjs --smoke --smoke-case count-to-2 --runs 1 --model glm-4v-flash --out-dir bench/evidence/cli-hybrid-windows-shared-state-smoke-count-to-2
```

## Result

- **PASS**, 2 rows (`gui-model` / `gui-cli-model`).
- GUI: 2 steps, 4 requests, 4,691 tokens, 13,785ms.
- GUI+CLI: 1 step, 2 requests, 2,232 tokens, 4,728ms.
- CLI selection rate and argument accuracy: **1.0**.
- Denied / escalated / unknown dispatch / request failures: **0**.
- Final-state and cleanup: **2/2**.
- `requestCount=6`, `remoteFetchAttempts=[]`.

## Digests

- Evidence: `d5b5479b4d81c361903677a08e868b936a09596f4a32feb097273313c64a12c0`
- Replay: `9bbf92f050f97d18abea83d67eb304cc19fcd66e5b4851a64bf7658e66374267`

Offline and ordered zero-network replay preserve PASS with `replayMatches=true`. This is smoke evidence only; `promotionReady=false`.
