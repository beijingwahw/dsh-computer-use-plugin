# Windows GUI/MCP shared-state `count-to-2` hybrid-v3 smoke

This is a **non-authoritative one-run physical Windows smoke**, not the sealed three-run campaign.

- Command: `DSH_MCP_HYBRID_WINDOWS_DEBUG=1 node bench/probe-mcp-hybrid-windows-ab.mjs --smoke --runs 1 --model glm-4v-flash --out-dir bench/evidence/mcp-hybrid-windows-shared-state-smoke-hybrid-v3-local-grounding`
- Model: `glm-4v-flash`; prompt: `hybrid-v3`; candidate: `neutral`.
- Rows: 2 (`gui-model` 1, `hybrid-model` 1).
- `gui-model`: 1/1 achieved, 2 steps, 2 physical dispatches, 4,425 tokens, 9,720 ms.
- `hybrid-model`: 1/1 achieved, 1 MCP step, 2,234 tokens, 4,237 ms, argument accuracy 1.0.
- Denied/escalated/unknown-dispatch/request failures: 0.
- Final-state passes: 1/1 per arm; cleanup passes: 1/1 per arm.
- Canonical requests: 6; `remoteFetchAttempts=[]`.
- Evidence digest: `7430acd2515b39345a4d3e52293210584c204e92c5b1e4df3d6c2034a59361f9`.
- Replay digest: `01450784d3b852a52b737107e2942ec930e183a14712715e304d4acabb8da638`.
- Offline and ordered replay: PASS, `replayMatches=true`, zero model requests.

The smoke verifies that exact-window UIA local grounding sufficiency skips redundant VLM grounding, the hybrid policy emits the full remaining delta in one MCP call, and both arms reach exact shared-state plus visible-UIA final truth.

Boundaries: real GLM, real Windows screen, physical GUI, real local MCP child, independent state+UIA final truth. No external MCP server, Desktop Host model E2E, cross-platform claim, broad generalization, comparative-best claim, SOTA claim, promotion readiness, or top-level goal completion.
