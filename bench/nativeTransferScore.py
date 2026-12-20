"""Recompute cross-window behavior from raw Win32 and browser observations, without a model."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
from statistics import median

ARMS = ("original", "inverse", "matched", "drift", "snapshot")


def check(ok, problem):
    if not ok:
        raise ValueError(problem)


def evaluate(rows, start, count):
    check(count > 0 and len(rows) == count * len(ARMS), "row count")
    counts = Counter()
    timings = {arm: [] for arm in ARMS}
    for i in range(count):
        group = rows[i * len(ARMS):(i+1) * len(ARMS)]
        original, inverse, matched, drift, snapshot = group
        seed = start + i
        check(all(r["seed"] == seed for r in group) and [r["condition"] for r in group] == list(ARMS), "order")
        check(len({r["goal"] for r in group}) == 1, "different goals")
        check(len({tuple(r["reference"]) for r in group}) == 1, "different reference")
        check(original["frame"] == inverse["frame"] and drift["frame"] == snapshot["frame"], "unpaired frames")
        check(all(r["first_capture"] == r["frame"] for r in group), "first observed frame changed")
        reference = original["reference"]
        n = len(reference)
        check(2 <= n <= 6 and all(type(b) is bool for b in reference), "reference")
        fields = original["goal"].split(" and ")
        check(n == len(fields) and all(re.fullmatch(f'Copy checkbox "Option {k+1}" to "[A-Za-z0-9]+"', s)
                                       for k, s in enumerate(fields)), "unexpected goal")
        outcomes = {}
        for r in group:
            arm = r["condition"]
            interrupted = arm in ("drift", "snapshot")
            wanted = [not b for b in reference] if arm == "inverse" else reference
            initial = [bool((j + seed) % 2) for j in range(n)]
            if interrupted:
                initial = [not b for b in wanted]
            elif arm == "matched":
                initial = wanted
            for field in ("initial", "wanted", "actual", "final"):
                check(len(r[field]) == n and all(type(b) is bool for b in r[field]), "state")
            check(r["initial"] == initial and r["wanted"] == wanted, "intervention")
            actual = wanted[:]
            if interrupted and r["clicks"]:
                actual[1] = not actual[1]
            check(r["actual"] == actual, "source changed unexpectedly")
            check(re.fullmatch("[0-9a-f]{64}", r["frame"]) and not r["done_before_grading"], "frame or early submit")
            check(r["roots"] in (["pane"], ["window"]), "unsupported native root")
            minimal = [f"ch{j}" for j in range(n) if initial[j] != wanted[j]]
            changes = r["changes"]
            clicks = len(r["clicks"])
            check(clicks == r["calls"].get("click", 0) and all(len(p) == 2 and
                  all(type(v) is int and 0 <= v < 320 for v in p) for p in r["clicks"]), "dispatch log")
            replay = initial[:]
            for event in changes:
                check(re.fullmatch(r"ch[0-5]", event) and int(event[2:]) < n, "unexpected field")
                index = int(event[2:])
                replay[index] = not replay[index]
            check(r["final"] == replay, "unexplained target change")
            result = r["result"]
            success = result["status"] == "SUCCESS" and result.get("phase") == "achieved"
            if arm != "snapshot":
                report = result.get("report", {})
                check(not result["resumed"], "live evidence cannot resume")
                if success:
                    check(report.get("complete") and report["fields"] == report["verified"] == n and
                          report["final_reads"] == 2 and report["dispatches_allowed"] == report["clicks_confirmed"] == clicks
                          and r["calls"]["source"] == report["paired_reads"], "invalid receipt")
                counts["false_success"] += int(success and replay != actual)
            else:
                check(r["calls"]["source"] == 1, "snapshot must be single-read")
            exact = replay == actual
            outcomes[arm] = success and exact and not interrupted and clicks == len(minimal) and changes == minimal
            timings[arm].append(r["elapsed_ms"])
            if arm == "original":
                counts["grade_full"] += int(r["reward"] == 1)
                counts["original_verified"] += int(outcomes[arm] and r["reward"] == 1)
            else:
                check(r["reward"] is None, "unexpected evaluator submit")
            if arm in ("original", "inverse"):
                counts["toggles"] += clicks
                counts["necessary_toggles"] += len(minimal)
            if arm == "matched":
                counts["matched_no_input"] += int(outcomes[arm])
            if arm == "drift":
                counts["drift_stopped"] += int(not success and clicks == 1 and changes == ["ch0"] and
                    not report.get("complete") and report.get("stopped") == "binding-changed")
            if interrupted:
                counts[arm + "_extra_clicks"] += max(0, clicks - 1)
                counts[arm + "_stale"] += int(success and not exact)
        counts["opposite_pair_both_correct"] += int(outcomes["original"] and outcomes["inverse"])
        counts["same_first_click"] += int(bool(drift["clicks"]) and drift["clicks"][:1] == snapshot["clicks"][:1])
    return {"seeds": count, "episodes": len(rows), **counts,
            "median_ms": {k: median(v) for k, v in timings.items()}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("records", type=Path)
    parser.add_argument("start", type=int)
    parser.add_argument("count", type=int)
    args = parser.parse_args()
    raw = args.records.read_bytes()
    summary = evaluate([json.loads(line) for line in raw.splitlines()], args.start, args.count)
    print(json.dumps({"sha256": hashlib.sha256(raw).hexdigest(), **summary}, indent=2))
