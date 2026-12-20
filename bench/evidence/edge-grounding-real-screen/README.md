# Real Edge-screen VLM grounding benchmark

## Scope

This benchmark reuses the accepted final screenshots and UIA trees from `bench/evidence/autonomy-edge-form-e2e/run-6.json`..`run-8.json`. Only the isolated Edge window rectangle is cropped and sent to the model; the desktop background is excluded from both requests and evidence.

Ground truth is limited to four independently observed UIA controls:

- `REPORT NAME` (`edit` → `input`)
- `OWNER` (`edit` → `input`)
- `NOTE` (`edit` → `input`)
- `APPLY REPORT` (`button`)

`window`, `pane`, `document`, and `text` nodes never count as control truth. Missing, duplicate, disabled, malformed, or out-of-crop targets fail closed.

## Arms

Each run performs one real `glm-4v-flash` request, then replays the same raw reply through production `groundElements` with four local-evidence configurations:

| Arm | Local evidence | Purpose |
|---|---|---|
| `raw` | none | Real VLM baseline |
| `uiaRefined` | production UIA elements | Structured-label geometry upper bound |
| `ocrRefined` | production control-region OCR hints | Vision-only local refinement |
| `mergedRefined` | production UIA+OCR merge | Actual autonomy evidence combination |

## Result

Three real requests, 2,391 prompt tokens, 1,074 completion tokens, zero blocked endpoint attempts.

| Arm | Hit rate | Mean matched IoU | Mean center error | False-positive rate |
|---|---:|---:|---:|---:|
| Raw VLM | 0/4 = 0 | 0.1981 | 91.4150 px | 0 |
| UIA refined | 4/4 = 1 | 0.9819 | 0.2237 px | 0 |
| OCR refined | 1/4 = 0.25 | 0.4036 | 67.0794 px | 0 |
| Merged refined | 4/4 = 1 | 0.9819 | 0.2237 px | 0 |

OCR often reads the current input value (`Q4 REPORT`, `Alice`, `Ready`) instead of the field label, so OCR-only refinement recovers only the button in this fixture. UIA preserves the field names and is the decisive structured evidence in the production merge.

`raw-replies.json` preserves the original model replies. Re-run with zero network requests:

```sh
node bench/probe-edge-grounding-real-screen.mjs --replay-only
```

Validate only the screenshot/UIA/OCR artifacts without calling a model:

```sh
node bench/probe-edge-grounding-real-screen.mjs --offline-only
```

## Boundary

This is a real isolated Edge-window screenshot benchmark with independent UIA control truth. It is not Desktop Host model E2E, Linux/macOS GUI validation, broad cross-app generalization, or comparative best-in-world evidence.
