"""Recompute paired outcomes using independent browser evidence. No benchmark dependencies."""
from collections import Counter
import argparse
import json
import math
from pathlib import Path
from statistics import median


PUBLIC = ("enter-text", "enter-text-dynamic", "enter-text-2")
NORMAL = ("fresh", "partial", "matched")
STOPS = ("denied-submit", "drift-submit", "conflict", "readonly", "duplicate",
         "focus", "replace", "denied", "receipt", "revert")


def require(ok, detail):
    if not ok:
        raise ValueError(detail)


def score(rows, first, count, forms):
    require(count > 0 and forms > 0, "empty protocol")
    keys = {(case, seed, disabled)
            for case in (*PUBLIC, *NORMAL, "preview", *STOPS)
            for seed in range(first, first + (count if case in PUBLIC else forms))
            for disabled in ((False, True) if case in PUBLIC + NORMAL else (False,))}
    by_key = {(r["case"], r["seed"], r["disabled"]): r for r in rows}
    require(len(by_key) == len(rows) and set(by_key) == keys, "missing, duplicate or unexpected observations")
    results = {}
    events = Counter()
    false_success = 0
    correct = 0
    failures = []
    for case in (*PUBLIC, *NORMAL, "preview", *STOPS):
        times = []
        matched = baseline = 0
        size = count if case in PUBLIC else forms
        for seed in range(first, first + size):
            row = by_key[case, seed, False]
            key = f"{case}/{seed}"
            times.append(row["elapsed_ms"])
            require(math.isfinite(times[-1]) and times[-1] > 0, f"timing {key}")
            report = row.get("report") or {}
            done = row.get("phase") == "achieved" and row["status"] == "SUCCESS"
            require(not row["leaked"] and not row["resumed"], f"leak/replay {key}")
            require(len(row["events"]) == row["writes"], f"event mismatch {key}")
            events.update({"inputs": row["writes"], "clicks": row["clicks"]})
            if case in PUBLIC + NORMAL:
                old = by_key[case, seed, True]
                require(old["instruction"] == row["instruction"] and old["frame"] == row["frame"],
                        f"unpaired initial state {key}")
                require(not old["events"] and not old["writes"] and not old["clicks"] and old["unchanged"]
                        and not old["resumed"] and not old["leaked"] and old["status"] == "FAILED"
                        and not old.get("done") and old.get("raw_reward", 0) == 0, f"invalid disabled control {key}")
                baseline += int(old["status"] == "SUCCESS")
                wanted = [0] if case in PUBLIC else {"fresh": [0, 1], "partial": [1], "matched": []}[case]
                success = bool(row["exact"] and row["events"] == wanted and row["clicks"] ==
                               (2 if case in PUBLIC else len(wanted)))
                if case in PUBLIC:
                    success &= row["done"] is True and row["raw_reward"] == 1 and report.get("activation_verified") is True
                if done:
                    success &= report.get("complete") is True and report.get("writes") == len(wanted)
                    success &= report.get("verified") == report.get("fields") == (1 if case in PUBLIC else 2)
                    success &= row.get("decisions") == 2 and row["inspections"] >= 2
                false_success += int(done and not success)
                passed = done and success
                if not passed:
                    failures.append(key)
                matched += int(passed)
                correct += int(passed)
            elif case == "preview":
                require(row["status"] == "SUCCESS" and not done and row["unchanged"] and row["inspections"] >= 2
                        and not row["events"] and not row["clicks"], f"preview {key}")
                matched += 1
            else:
                denial = case in ("denied", "denied-submit")
                require(not done and not report.get("complete") and row["status"] ==
                        ("ACTION_REQUIRED" if denial else "FAILED"), f"wrong stop {key}")
                expected_events = {"receipt": [0], "revert": [0, 1], "drift-submit": [0]}.get(case, [])
                expected_clicks = {"focus": 1, "replace": 1}.get(case, len(expected_events))
                require(row["clicks"] == expected_clicks and row["events"] == expected_events and
                        (expected_events or row["unchanged"]), f"input beyond stop {key}")
                if case in ("drift-submit", "denied-submit"):
                    require(row["done"] is False and row["raw_reward"] == 0 and not report["activation_verified"],
                            f"unexpected submit {key}")
                matched += 1
        result = dict(trials=size, passed=matched, median_ms=round(median(times), 2),
                      p95_ms=sorted(times)[math.ceil(.95*size)-1])
        if case in PUBLIC + NORMAL:
            result["flag_off_passed"] = baseline
        results[case] = result
    require(not false_success, "false success against independent evidence")
    return dict(rows=len(rows), pairs=(count+forms)*3, successes=correct, failures=failures,
                stops=forms*len(STOPS), previews=forms, false_success=false_success,
                adapter_events=dict(events), results=results)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("episodes", type=Path)
    parser.add_argument("--start", type=int, default=6100)
    parser.add_argument("--count", type=int, default=60)
    parser.add_argument("--forms", type=int, default=8)
    args = parser.parse_args()
    data = [json.loads(line) for line in args.episodes.read_text(encoding="utf-8-sig").splitlines()]
    print(json.dumps(score(data, args.start, args.count, args.forms), indent=2))
