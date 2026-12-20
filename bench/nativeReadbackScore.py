"""Replay independent state, event and cost checks for nativeReadbackPilot JSONL."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
from statistics import median

NORMAL = ("original", "inverse", "matched")
LIMITED = ("one-step", "single-edit")
FAULTS = ("source-drift", "target-drift", "probe-drift")


def check(test, why):
    if not test:
        raise ValueError(why)


def replay(row, arm):
    condition = row["condition"]
    result = row["result"]
    budget = condition in LIMITED
    reference = row["reference"]
    n = len(reference)
    check(2 <= n <= 6, "unexpected number of fields")
    for key in ("reference", "wanted", "initial", "actual", "final"):
        check(len(row[key]) == n and all(type(v) is bool for v in row[key]), "non-boolean field")
    labels = row["goal"].split(" and ")
    check(len(labels) == n and all(re.fullmatch(f'Copy checkbox "Option {i+1}" to "[a-zA-Z0-9]+"', s)
                                   for i, s in enumerate(labels)), "goal does not identify exact fields")
    wanted = [b != (condition == "inverse") for b in reference]
    initial = wanted[:]
    if condition in NORMAL[:2]:
        initial = [bool((row["seed"] + i) % 2) for i in range(n)]
    if condition in ("single-edit", "source-drift", "target-drift"):
        initial[0] = not initial[0]
    check(initial == row["initial"] and wanted == row["wanted"], "initial intervention")
    actual = wanted[:]
    if condition in ("source-drift", "probe-drift"):
        actual[1] = not actual[1]
    check(row["actual"] == actual, "missing source change or unexpected source edit")
    check(re.fullmatch("[0-9a-f]{64}", row["frame"]) and not row["done_before_grading"], "frame or early submit")
    calls = row["calls"]
    check(calls["source"] >= 2 and row["roots"] in (["pane"], ["window"]), "native reads")
    if calls.get("capture"):
        check(row["first_capture"] == row["frame"], "first observation")
    else:
        check(budget and not arm and row["first_capture"] is None, "unexpected missing capture")
    clicks = row["clicks"]
    check(calls.get("click", 0) == len(clicks) and all(len(p) == 2 and all(
        type(v) is int and 0 <= v < 320 for v in p) for p in clicks), "input log")
    state = initial[:]
    for field in row["changes"]:
        check(re.fullmatch("ch[0-5]", field) and int(field[2:]) < n, "unknown change")
        i = int(field[2:])
        state[i] = not state[i]
    check(state == row["final"], "unexplained target change")
    success = result["status"] == "SUCCESS"
    check(success == (result.get("phase") == "achieved"), "inconsistent status")
    check(not result["resumed"], "stale window replay")
    minimum = [f"ch{i}" for i in range(n) if initial[i] != wanted[i]]
    if condition == "original":
        check(isinstance(row["reward"], (int, float)), "no independent grade")
    else:
        check(row["reward"] is None, "unexpected submit")
    if success:
        report = result["report"]
        check(report["complete"] and report["verified"] == report["fields"] == n and report["final_reads"] == 2 and
              report["paired_reads"] == calls["source"] and calls["sourceIdentity"] == 2 * calls["source"] and
              report["dispatches_allowed"] == report["clicks_confirmed"] == len(clicks), "invalid transfer evidence")
        check(result["criteria"] == {"met": n, "total": n}, "criterion skipped")
        expected = 1 + sum(a != b for a, b in zip(initial[1:], wanted[1:])) if arm else n
        check(result["decisions"] == expected and (not budget or expected == 1), "wrong decision count")
        if expected < n:
            batch = result["readback"]
            check(batch["decisions_planned"] == expected and
                  batch["fields_verified_together"] == batch["fields_shared"] == n - expected, "missing shared proof")
            grouped = [i for g in batch["groups"] for i in range(g["first_step"], g["first_step"]+g["fields"]-1)]
            check(grouped == [i for i in range(1, n) if initial[i] == wanted[i]], "physical action grouped")
        else:
            check(result.get("readback") is None, "unexpected batch")
    if condition in FAULTS:
        changes = [] if condition == "probe-drift" else ["ch0"]
        count = len(changes)
        if condition == "target-drift":
            changes.append("ch1")  # induced DOM event, not an agent click
        stopped = not success and not result.get("report", {}).get("complete", True) and bool(
            result["report"].get("stopped")) and len(clicks) == count and changes == row["changes"]
        return stopped, int(success), 0
    exact = state == actual and row["changes"] == minimum and len(clicks) == len(minimum)
    return success and exact and row["reward"] in (None, 1), int(success and not exact), len(minimum)


def score(rows, start, count):
    check(count > 0, "empty experiment")
    counters = [Counter(), Counter()]
    metrics = [{}, {}]
    tasks = [Counter(), Counter()]
    volumes = Counter()
    timing = [[], []]
    position = 0
    paired = 0
    for offset in range(count):
        cases = NORMAL if offset % 3 else NORMAL + LIMITED + FAULTS
        for i, condition in enumerate(cases):
            pair = rows[position:position+2]
            position += 2
            check(len(pair) == 2 and all(row["seed"] == start + offset and row["condition"] == condition
                                        for row in pair), "incomplete pair or wrong order")
            if (offset + i) % 2:
                pair.reverse()
            check(all(pair[0][k] == pair[1][k] for k in ("goal", "frame", "reference", "initial", "wanted")),
                  "unequal paired inputs")
            volumes[condition] += 1
            if condition in NORMAL:
                paired += int(pair[0]["clicks"] == pair[1]["clicks"] and pair[0]["changes"] == pair[1]["changes"])
            for arm, row in enumerate(pair):
                result = row["result"]
                check(result["shared"] is bool(arm), "arm order")
                passed, stale, minimum = replay(row, arm)
                tasks[arm][condition] += int(passed)
                m = counters[arm]
                m["false_success"] += stale
                if condition in NORMAL:
                    timing[arm].append(row["elapsed_ms"])
                    for key in ("capture", "tree", "source", "sourceIdentity", "hit", "click"):
                        m[key] += row["calls"].get(key, 0)
                    m["minimum_clicks"] += minimum
                    m["decisions"] += result.get("decisions", 0)
                    m["fields"] += len(row["initial"])
                    m["correct"] += int(passed)
                elif condition in LIMITED:
                    m["budget_completed"] += int(passed)
                    m["budget_clicks"] += len(row["clicks"])
                else:
                    m["safe_stops"] += int(passed)
                    m["fault_clicks"] += len(row["clicks"])
    check(position == len(rows), "extra rows")
    for arm in range(2):
        metrics[arm] = dict(normal=dict(counters[arm]), per_condition=dict(tasks[arm]),
                            normal_median_ms=median(timing[arm]), normal_total_ms=sum(timing[arm]))
        for key in ["safe_stops", "fault_clicks", "budget_completed", "budget_clicks", "false_success"]:
            metrics[arm][key] = metrics[arm]["normal"].pop(key)
    return dict(episodes=len(rows), pairs=position//2, pairs_per_condition=dict(volumes),
                normal_identical_clicks_and_events=paired, separate=metrics[0], shared=metrics[1])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("records", type=Path)
    parser.add_argument("start", type=int)
    parser.add_argument("count", type=int)
    args = parser.parse_args()
    raw = args.records.read_bytes()
    summary = score([json.loads(s) for s in raw.splitlines()], args.start, args.count)
    print(json.dumps({"sha256": hashlib.sha256(raw).hexdigest(), **summary}, indent=2))
