# Local Grounding Sufficiency Gate Design

## Goal

Reduce redundant VLM grounding calls in long-horizon desktop automation when exact-window UIA evidence already uniquely identifies every interactive candidate. The gate is deterministic, bounded, default-off, and fail-soft: missing, ambiguous, malformed, low-confidence, or non-UIA evidence must fall back to the existing VLM grounding path.

Research basis:

- ScreenSpot-Efficiency, [arXiv:2611.41659](https://arxiv.org/abs/2611.41659): accuracy must be evaluated together with latency and visual-token cost.
- Harness Tax for GUI Agents, [arXiv:2611.36377](https://arxiv.org/abs/2611.36377): interface and observation choices materially change model behavior and cost.
- GUI-HARVEST, [arXiv:2610.00948](https://arxiv.org/abs/2610.00948): harness changes require repeated, held-out validation rather than assumed benefit.

## Cost audit

The final four-case, three-repeat Windows/GLM campaign produced 24 rows. Baseline averaged 7.5 steps, 6.33 requests, and 967.67 tokens; stage-aware averaged 9.25 steps, 12.42 requests, and 1723.58 tokens. Stage-aware success improved from 0/12 to 12/12, but every additional recovery action also triggered fresh window-crop grounding requests. The held-out harness evaluator therefore rejected promotion on cost regression.

The dominant avoidable cost is not scene semantics but repeated array-shaped VLM grounding replies after UIA already exposes the exact `NAME`, `AMOUNT`, `NEXT NAME`, `NEXT AMOUNT`, `BACK`, and `SAVE REPORT` controls.

## Gate contract

The gate may skip one initial VLM grounding call only when all conditions hold:

1. The feature is explicitly enabled.
2. Candidate labels are nonempty, normalized, unique, and bounded to 32.
3. An exact UIA window rectangle is available and the current frame has a valid window crop.
4. Every candidate label maps to exactly one structured `source: 'uia'` element.
5. Every structured UIA element has a nonempty label covered by the candidate set; unnamed or extra controls disable the gate.
6. Every UIA box is finite, positive-area, inside the frame, and has confidence at least 0.9.
7. No OCR-only, fuzzy, duplicate, conflicting, or degraded evidence is used to satisfy the gate.

The gate returns only secret-safe counts and closed reason codes. It never returns labels, boxes, payloads, or model text.

## Runtime behavior

When sufficient, `createPerceive` keeps the UIA/OCR local elements in the world snapshot, records `vlm-local-grounding-sufficiency` and `vlm-local-grounding-skip:1`, and omits the VLM grounding pass. Scene-semantics reading remains independent and unchanged. When insufficient, the existing `runGroundingSpine` path runs byte-for-byte as before.

The gate does not alter action execution, approval, freshness, surface, Action Spine, final-state observation, or any production default.

## Completed real A/B

The default-off gate was evaluated as a third arm in the four-case, three-repeat Windows/GLM campaign:

| Arm | Success | Avg steps | Avg requests | Avg tokens |
| --- | ---: | ---: | ---: | ---: |
| baseline | 0/12 | 7.50 | 5.17 | 935.33 |
| stage-aware | 12/12 | 9.25 | 11.75 | 1703.08 |
| stage-aware + local grounding | 12/12 | 9.25 | 1.00 | 222.00 |

The local-grounding arm observed **111 assessed / 111 sufficient / 111 skipped frames**. The campaign produced **36 rows**, **125 canonical requests**, **215 logical requests**, **90 cache hits**, and **59,610 prompt / 13,518 completion tokens**. Every request succeeded, no blocked or non-allowlisted network attempt occurred, and every row cleaned up successfully.

Evidence digest: `e2eaa5f80f01a555c111ff6a43aad3ee1b71c4b43b7908338179b34416a12221`. Selection digest: `0a1d2ae12307f8261632b49c6d1684ecf72f0cc33e2b04076c7c523e1cdffea2`. Zero-network replay passed with `requestCount=0`, `replayMatches=true`, and `selectionReplayMatches=true`; three image-byte and three stable-image-identity drifts were disclosed while hard request identity and the evidence digest stayed matched. Offline validation passed all 36 rows with zero requests. Full evidence: `bench/evidence/autonomy-long-horizon-multi-case-local-grounding-ab/README.md`.

## Acceptance

- Pure-core tests cover sufficient, duplicate, missing, extra, unnamed, malformed, out-of-bounds, low-confidence, and non-UIA cases.
- Perception integration proves zero grounding calls when sufficient and unchanged fallback when insufficient.
- Real A/B preserved 12/12 stage-aware success while reducing average requests from 11.75 to 1.00 and average tokens from 1703.08 to 222.00 on the controlled fixture family.
- Exact replay remained deterministic under the hard request identity contract, with image-only drift explicitly audited.
- The feature remains default-off because the evidence is limited to one Windows fixture family and does not establish broad generalization, cross-platform behavior, comparative best-in-world performance, SOTA, or top-level goal completion.
