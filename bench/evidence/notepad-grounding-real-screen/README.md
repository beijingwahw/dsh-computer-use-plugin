# Real Notepad-screen VLM grounding benchmark

## Scope

This benchmark reuses the accepted final window crops and UIA trees from `bench/evidence/autonomy-notepad-vlm-e2e/run-1.json`..`run-3.json`. Each source PNG is already the exact `312×282` Notepad window crop mapped from a `1600×1000` perception frame; desktop background is excluded from requests and evidence.

Ground truth is limited to ten independently observed UIA interactive controls:

- `文本编辑器` (`DocumentControl` → `input`)
- `文件`, `编辑`, `查看`, `新建标签页`, `新建窗口`, `打开`, `最近使用`, `保存`, `另存为` (`menuitem` → `menu`)

`window`, `pane`, and `text` nodes never count as control truth. Missing, duplicate, disabled, malformed, or out-of-crop targets fail closed. The partially visible `另存为` row is clipped to the crop and accepted only when its center remains inside.

## Arms

Each run performs one real `glm-4v-flash` request, then replays the same raw reply through production `groundElements` with four local-evidence configurations:

| Arm | Local evidence | Purpose |
|---|---|---|
| `raw` | none | Real VLM baseline |
| `uiaRefined` | production UIA elements | Structured-label geometry upper bound |
| `ocrRefined` | production control-region OCR hints | Vision-only local refinement |
| `mergedRefined` | production UIA+OCR merge | Actual autonomy evidence combination |

## Result

Three real requests, 1,341 prompt tokens, 1,640 completion tokens, zero blocked endpoint attempts.

| Arm | Hit rate | Mean matched IoU | Mean center error | False-positive rate |
|---|---:|---:|---:|---:|
| Raw VLM | 0/10 = 0 | 0.0527 | 82.3439 px | 0.1905 |
| UIA refined | 6/10 = 0.60 | 0.9594 | 0.4129 px | 0.1905 |
| OCR refined | 0/10 = 0 | 0.0527 | 82.3439 px | 0.1905 |
| Merged refined | 6/10 = 0.60 | 0.9594 | 0.4129 px | 0.1905 |

Per-run UIA/merged hits were `8/10`, `5/10`, and `5/10`. The raw VLM emitted only six of ten target labels on average; conservative refinement can repair geometry for emitted unique labels but cannot create a missing VLM prediction. `文本编辑器`, `保存`, `另存为`, `打开`, and `最近使用` therefore remain misses. OCR produced zero structured role hints on this menu-heavy crop, so the OCR-only arm is unchanged rather than falsely claimed as successful.

`raw-replies.json` preserves the original model replies. Re-run with zero network requests:

```sh
node bench/probe-notepad-grounding-real-screen.mjs --replay-only
```

Validate only the screenshot/UIA/OCR artifacts without calling a model:

```sh
node bench/probe-notepad-grounding-real-screen.mjs --offline-only
```

## Boundary

This is the second application-family real-screen grounding benchmark with independent UIA control truth and zero container leakage. It is not Desktop Host model E2E, Linux/macOS GUI validation, broad cross-app generalization, comparative best-in-world evidence, or completion of the top-level goal.
