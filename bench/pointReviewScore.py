"""Reconstruct proposal/crop projections and score a frozen ClickWise sample locally."""
from collections import Counter, defaultdict
import argparse
import json
import math
from pathlib import Path
import random
import re
import statistics
from pointReviewPilot import select, sha, HASH, STATES

ABSTAIN = {"disagreement", "refused", "dimmed-region", "weak-contrast", "negative-review"}
POINT = re.compile(r"\[\s*(-1|0|[1-9]\d{0,3})\s*,\s*(-1|0|[1-9]\d{0,3})\s*\]")


def project(answer, width, height, x=0, y=0):
    match = POINT.fullmatch(answer["text"].strip())
    if answer["finish"] != "stop" or not match:
        return "malformed"
    a, b = map(int, match.groups())
    if a == b == -1:
        return "refused"
    if not (0 <= a <= 1000 and 0 <= b <= 1000):
        return "malformed"
    return [x+min(width-1, a*width//1000), y+min(height-1, b*height//1000)]


def validate(r, row):
    assert row["id"] == r["id"]
    assert type(row["ms"]) is int and row["ms"] > 0
    trace = row["trace"]
    assert 1 <= len(trace) <= 3
    for resp in trace:
        assert re.fullmatch("[0-9a-f]{64}", resp["digest"])
        assert type(resp["ms"]) is int and resp["ms"] >= 0
    width, height = r["width"], r["height"]
    single = project(trace[0], width, height)
    count = row["baseCalls"]
    baseline = single
    if isinstance(single, list):
        assert count == 2 and len(trace) >= 2
        w, h = math.ceil(width*.55), math.ceil(height*.55)
        left = max(0, min(width-w, math.floor(single[0]-w*.38+.5)))
        top = max(0, min(height-h, math.floor(single[1]-h*.62+.5)))
        second = project(trace[1], w, h, left, top)
        if not isinstance(second, list):
            baseline = second
        elif math.dist(single, second) > min(24, max(4, min(width, height)*.015)):
            baseline = "disagreement"
    else:
        assert count == 1
    assert row["baseline"] == baseline
    checked = row["checked"]
    if not isinstance(baseline, list):
        assert len(trace) == count and checked == baseline
    elif len(trace) == count:
        # The deterministic pixel veto is additionally verified by exact image replay.
        assert checked in ("weak-contrast", "dimmed-region")
    else:
        assert len(trace) == count + 1
        review = trace[-1]
        vote = review["text"].strip() if review["finish"] == "stop" else ""
        assert checked == (baseline if vote == "YES" else "negative-review" if vote == "NO" else "malformed")
    pixels = checked if checked in ("weak-contrast","dimmed-region") else baseline
    if "pixels" in row:
        assert row["pixels"] == pixels
    return single, baseline, pixels, checked


def outcome(r, result):
    if not isinstance(result, list):
        if result not in ABSTAIN:
            return "invalid"
        return "refused"
    assert len(result) == 2 and all(type(x) is int for x in result)
    x, y = result
    assert 0 <= x < r["width"] and 0 <= y < r["height"]
    if r["state"] != "actionable":
        return "point"
    l, t, right, b = r["target_box"]
    return "hit" if l <= x <= right and t <= y <= b else "miss"


def summarize(pairs):
    totals = Counter()
    subset = {k: Counter() for k in STATES}
    for state, decision in pairs:
        subset[state][decision] += 1
        totals[state] += 1
    clicks = subset["actionable"]["hit"] / totals["actionable"]
    refusal = statistics.mean(subset[k]["refused"] / totals[k] for k in STATES[1:])
    return dict(counts=subset, click_accuracy=clicks, mean_refusal=refusal,
                overall=(clicks+refusal)/2, invalid=sum(row["invalid"] for row in subset.values()))


def resample(groups, repetitions):
    # Resample whole applications as clusters, preserving observation pairs.
    # Each cluster carries denominators and the change in correct decisions per state.
    rng = random.Random(20261213)
    clusters = list(groups.values())
    stats = []
    for _ in range(repetitions):
        draws = rng.choices(clusters, k=len(clusters))
        counts = list(map(sum, zip(*draws)))
        if min(counts[:4]) == 0:
            continue
        delta = [counts[i+4] / counts[i] for i in range(4)]
        stats.append((delta[0]+sum(delta[1:])/3)/2)
    stats.sort()
    return dict(apps=len(groups), draws=len(stats), seed=20261213,
                percentile95=[stats[int(q*(len(stats)-1))] for q in (.025,.975)])


def score(tasks, rows, repetitions=5000):
    if not __debug__ or len(rows) != len(tasks) or not rows:
        raise ValueError("Assertions and complete paired logs required")
    arms = ("single", "baseline", "pixels", "checked")
    scores = {key: [] for key in arms}
    reasons, calls, lost = Counter(), Counter(), Counter()
    groups = defaultdict(lambda: [0]*8)
    pixel_groups = defaultdict(lambda: [0]*8)
    for task, row in zip(tasks, rows):
        results = validate(task, row)
        state = task["state"]
        index = STATES.index(state)
        group = groups[task["application"]]
        group[index] += 1
        for key, result in zip(arms, results):
            scores[key].append((state, outcome(task, result)))
        old, pixels, new = [scores[k][-1][1] for k in arms[1:]]
        correct = "hit" if state == "actionable" else "refused"
        group[4+index] += int(new == correct) - int(old == correct)
        pg = pixel_groups[task["application"]]
        pg[index] += 1
        pg[4+index] += int(pixels == correct) - int(old == correct)
        if old != new:
            reasons[row["checked"]] += 1
            if old == "hit":
                lost[row["checked"]] += 1
        calls[len(row["trace"])] += 1
    result = {k: summarize(v) for k, v in scores.items()}
    result.update(samples=len(rows), calls=calls, total_calls=sum(k*v for k,v in calls.items()),
                  new_vetoes=reasons, lost_hits=lost, additional_reviews=sum(len(row["trace"])-row["baseCalls"] for row in rows),
                  median_ms=statistics.median(row["ms"] for row in rows),
                  paired_overall_delta=result["checked"]["overall"]-result["baseline"]["overall"],
                  pixel_overall_delta=result["pixels"]["overall"]-result["baseline"]["overall"],
                  pixel_bootstrap=resample(pixel_groups, repetitions),
                  cluster_bootstrap=resample(groups, repetitions))
    return result


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("root", type=Path)
    p.add_argument("log", type=Path)
    p.add_argument("--split", choices=(*HASH, "replication"), default="test")
    p.add_argument("--count", type=int, default=64)
    args = p.parse_args()
    raw = args.log.read_bytes()
    records = [json.loads(line) for line in raw.splitlines()]
    if args.split == "replication":
        assert all("pixels" in row for row in records)
    stats = score(select(args.root, args.split, args.count), records)
    print(json.dumps(dict(sha256=sha(raw), split=args.split, **stats), indent=2))
