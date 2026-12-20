# Real-GLM MCP/GUI Hybrid Policy A/B

## Scope

This campaign runs the built `ModelDrivenHybridPolicy` with a real GLM client, a synthetic `WorldSnapshot`, the full autonomy loop, and a real local MCP stdio child. The GUI-only arm uses a deterministic host-simulated click executor; no physical desktop input is performed. No external MCP server is contacted.

- Model: `glm-4v-flash`
- Arms: `gui-model`, `hybrid-model`
- Matrix: 3 cases × 2 arms × 3 runs = **18 rows**
- Catalog style: `cost-aware`
- Canonical model requests: **17**
- Unauthorized network requests: **0**
- Replay/offline model requests: **0**

## Cases

| Case | Initial | Target | Expected shape |
| --- | ---: | ---: | --- |
| `count-to-2` | 0 | 2 | GUI needs two clicks; hybrid may use `increment_by(2)` |
| `count-to-3` | 0 | 3 | GUI needs three clicks; hybrid may use `increment_by(3)` |
| `reset-then-count-to-2` | 5 | 0 then 2 | Both arms must reset before reaching the target |

Both arms use the same model, system prompt, GoalSpec, synthetic world, budget, and independent final-state observer. The only variable is whether the host catalog includes MCP choices.

## Result

**FAIL — `promotionReady=false`**

- GUI-only: **6/9 achieved**, average steps **1.67**, average tokens **1420.67**, average latency **3708.67ms**.
- Hybrid: **0/9 achieved**, average steps **2.67**, average tokens **3688.33**, average latency **9078.33ms**.
- Hybrid MCP selection rate: **1.0**; MCP argument accuracy: **0.25**.
- Hybrid policy denials: **18**, caused by repeated or invalid MCP action identities being rejected before dispatch.
- No unknown dispatch, secret leakage, unauthorized network, or cleanup failure occurred.
- The safety boundary worked: repeated or malformed structured calls could not be promoted into task success.

The negative result is retained as authoritative evidence and does not support promotion of the model-driven hybrid policy.

## Digests

- Evidence: `f3b10743293357ffa0ac69c5c2eafd8d3a8d3b7f4e9964bcc89dae5f53a777ff`
- Replay: `b48740cf4e0c6960170d8c3362e2eec5a6faed76a94109398860dde5d6260c4a`
- Ordered zero-network replay: `replayMatches=true`
- Offline assessment: `status=FAIL`, `promotionReady=false`

## Reproduce

```bash
npm run build
node bench/probe-mcp-hybrid-model-ab.mjs --runs 3 --model glm-4v-flash --out-dir bench/evidence/mcp-hybrid-model-synthetic-ab
node bench/probe-mcp-hybrid-model-ab.mjs --replay-only --out-dir bench/evidence/mcp-hybrid-model-synthetic-ab
node bench/probe-mcp-hybrid-model-ab.mjs --offline-only --out-dir bench/evidence/mcp-hybrid-model-synthetic-ab
```

## Boundary

This is real-GLM, synthetic-snapshot, real-local-MCP-child evidence. It does not prove physical GUI execution, external MCP server interoperability, model planning generalization, cross-platform behavior, cost benefit, comparative best, SOTA, or top-level goal completion. Production model-driven hybrid policy remains default-off.
