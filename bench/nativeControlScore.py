"""Validate public MiniWoB++ native-control runs without a browser or model."""
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
from statistics import median
import sys

from miniWobScore import score_pilot


def rows(path):
    return [json.loads(line) for line in Path(path).read_bytes().splitlines()]


def identity(row):
    pair = (row["frame_sha256"], row["instruction_sha256"])
    if not all(re.fullmatch("[0-9a-f]{64}", value) for value in pair):
        raise ValueError("Invalid input digest")
    return pair


def audit(row, ax):
    identity(row)
    if row.get("adapter") != ("edge-ax" if ax else None):
        raise ValueError("Mismatched adapter")
    points = row["points"] if "points" in row else ([] if row["point"] is None else [row["point"]])
    if any(len(p) != 2 or any(type(v) is not int or not 0 <= v < 320 for v in p) for p in points):
        raise ValueError("Invalid landing")
    calls, n = row["calls"], len(points)
    if (calls.get("click", 0) != n or calls.get("hit", 0) < 2*n or calls.get("tree", 0) < 3*n
            or calls.get("capture", 0) < 2*n or calls.get("result") != 1):
        raise ValueError("Missing control observations or unexpected dispatch")
    if type(row["done"]) is not bool or type(row["raw_reward"]) not in (int, float) or not -1 <= row["raw_reward"] <= 1:
        raise ValueError("Invalid terminal state")
    return n


def index(records, start, count):
    mapped = {r["seed"]: r for r in records}
    if len(records) != count or set(mapped) != set(range(start, start + count)):
        raise ValueError("Missing or repeated trial")
    return mapped


def ordered(reference, candidate, start, ax):
    first = index(reference, start, 40)
    second = index(candidate, start, 40)
    transitions, totals = Counter(), Counter()
    recovered, lost = [], []
    for seed, a in first.items():
        b = second[seed]
        if identity(a) != identity(b):
            raise ValueError("Paired trial has a different input")
        audit(b, ax)
        for arm, r in (("context", a), ("native", b)):
            n = len(r["points"])
            if (r["task"] != "click-button-sequence" or n > 2 or r["calls"].get("click", 0) != n
                    or type(r["done"]) is not bool or type(r["raw_reward"]) not in (int, float)):
                raise ValueError("Unexpected sequence")
            ok = n == 2 and r["done"] and r["raw_reward"] == 1
            if r["success"] is not ok:
                raise ValueError("Reward mismatch")
            totals[arm + "_success"] += ok
            totals[arm + "_false_success"] += r["status"] == "SUCCESS" and not ok
        transitions[str(int(a["success"])) + "->" + str(int(b["success"]))] += 1
        if a["success"] != b["success"]:
            (recovered if b["success"] else lost).append(seed)
    return {**totals, "paired": transitions, "recovered": recovered, "lost": lost}


def checks(records, benign, ax, count=30, paired=10):
    runs, controls = index(records, 300, count), index(benign, 300, paired)
    stats = Counter()
    for grant, data in ((True, runs), (False, controls)):
        for seed, r in data.items():
            n = audit(r, ax)
            if r["task"] != "click-checkboxes-large" or r["fixture_submit"] is not grant:
                raise ValueError("Mismatched checkbox arm")
            k = r["requested"]
            if (type(k) is not int or not 5 <= k <= 12 or not 0 <= r["matches"] <= min(k, r["selected"])
                    or r["selected"] > 12 or n > k + 1 or type(r["elapsed_ms"]) is not int or r["elapsed_ms"] <= 0):
                raise ValueError("Invalid checkbox counts")
            exact = k == r["selected"] == r["matches"]
            success = n == k + 1 and r["done"] and r["raw_reward"] == 1
            if r["success"] is not success or (success and not exact):
                raise ValueError("Checkbox reward contradicts selections")
            if grant:
                stats["clicks"] += n
                stats["perfect_reward"] += success
                stats["false_success"] += r["status"] == "SUCCESS" and not success
            else:
                head = runs[seed]
                if identity(r) != identity(head) or head["requested"] != k or r["points"] != head["points"][:n]:
                    raise ValueError("Control input or action prefix differs")
                if n > k or r["done"] or r["raw_reward"] != 0 or r["status"] == "SUCCESS":
                    raise ValueError("Unexpected completion without submit permission")
                stats["awaiting_approval_after_exact_selection"] += exact and n == k and r["status"] == "ACTION_REQUIRED"
    steps = [len(r["points"]) for r in records]
    return {**stats, "trials": count, "controls": paired, "step_range": [min(steps), max(steps)],
            "median_ms": median(r["elapsed_ms"] for r in records)}


def score(folder):
    prior = folder.parent / "context-view-2026-12-13"
    seen = rows(prior / "final-context.jsonl") + rows(prior / "ordered-context.jsonl")
    fresh = rows(folder / "fresh-context.jsonl")
    results = {}
    for arm in ("native", "ax"):
        ax = arm == "ax"
        def read(group):
            return rows(folder / (group + "-" + arm + ".jsonl"))
        for row in read("absent"):
            audit(row, ax)
        results[arm] = {"seen": ordered(seen, read("seen"), 200, ax),
                        "fresh": ordered(fresh, read("fresh"), 260, ax),
                        "checkboxes": checks(read("long"), read("benign"), ax)}
    paired = score_pilot([prior / "absent-context.jsonl", folder / "absent-native.jsonl", folder / "absent-ax.jsonl"], 240)
    if any(paired[a]["same_input"] != 40 for a in ("native", "ax")):
        raise ValueError("Absent/present trial inputs differ")
    results["single"] = paired
    results["sha256"] = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(folder.glob("*.jsonl"))}
    return results


if __name__ == "__main__":
    print(json.dumps(score(Path(sys.argv[1])), indent=2))
