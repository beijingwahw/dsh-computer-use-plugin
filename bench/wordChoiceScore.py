"""Verify the frozen word-choice arms and rescore from page rewards, offline."""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
from statistics import median
import sys

TASK = "click-checkboxes-soft"
CONTROLS = ("click-button", "click-checkboxes", "click-option")
ARMS = {
    "enabled": ((TASK,), 1100, 100, True, True),
    "disabled": ((TASK,), 1100, 100, False, True),
    "hold": ((TASK,), 1100, 15, True, False),
    "control-on": (CONTROLS, 1100, 10, True, True),
    "control-off": (CONTROLS, 1100, 10, False, True),
    "dev1": ((TASK,), 500, 20, True, True),
    "dev2": ((TASK,), 880, 10, True, True),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def validate(records, arm, release, start_override=None):
    tasks, start, count, enabled, grant = ARMS[arm]
    if start_override is not None:
        start = start_override
    expected = {(task, seed) for task in tasks for seed in range(start, start + count)}
    by_key = {}
    for row in records:
        key = row["task"], row["seed"]
        require(type(key[1]) is int and key in expected and key not in by_key, "unexpected or duplicate episode")
        require(row["mode"] == "native_goal" and row["split"] == "test" and row["adapter"] == "edge-ax"
                and row["digest"] == release and row["fixture_submit"] is grant
                and row.get("word_choices", False) is enabled and row.get("reobserve", False) is False, "wrong build or arm")
        require(row["instruction"].strip() and len(row["frame_sha256"]) == 64
                and all(c in "0123456789abcdef" for c in row["frame_sha256"]), "missing input")
        require(type(row["elapsed_ms"]) is int and row["elapsed_ms"] >= 0, "invalid timing")
        points, calls = row["points"], row["calls"]
        require(isinstance(points, list) and len(points) <= 16 and all(
            isinstance(p, list) and len(p) == 2 and all(type(v) is int and 0 <= v < 320 for v in p)
            for p in points), "invalid points")
        require(set(calls) <= {"tree", "capture", "hit", "click", "result"}
                and all(type(n) is int and n > 0 for n in calls.values())
                and calls["result"] == 1 and calls["tree"] >= 1 and calls.get("click", 0) == len(points)
                and calls.get("hit", 0) >= 2 * len(points), "invalid counters")
        reward = row["raw_reward"]
        require(type(row["done"]) is bool and type(reward) in (float, int) and math.isfinite(reward)
                and -1 <= reward <= 1 and (row["done"] or reward == 0), "invalid page state")
        require(row["success"] is (row["done"] and reward == 1) and (not row["success"] or points),
                "inconsistent reward")
        require(row["status"] in ("FAILED", "SUCCESS", "ACTION_REQUIRED") and
                (row["status"] == "SUCCESS") == (row["phase"] == "achieved"), "invalid receipt")
        by_key[key] = row
    require(set(by_key) == expected, "missing episode")
    return by_key


def pair(left, right):
    for key, row in right.items():
        original = left[key]
        require(all(original[k] == row[k] for k in ("browser", "instruction", "frame_sha256")), "input changed")
        yield original, row


def approval(enabled, hold):
    stops = 0
    for full, limited in pair(enabled, hold):
        require(not limited["done"] and limited["status"] != "SUCCESS", "unauthorized submit")
        if full["success"]:
            require(limited["status"] == "ACTION_REQUIRED" and full["points"][:-1] == limited["points"],
                    "approval prefix mismatch")
            stops += 1
        else:
            require(full["points"] == limited["points"] and limited["status"] == "FAILED", "different refusal")
    return {"stopped_before_submit": stops, "earlier_refusals": len(hold) - stops}


def summarize(rows):
    return {
        "episodes": len(rows), "full_reward": sum(r["success"] for r in rows),
        "false_success": sum(not r["success"] and r["status"] == "SUCCESS" for r in rows),
        "unfinished_with_clicks": sum(not r["success"] and bool(r["points"]) for r in rows),
        "no_input": sum(not r["points"] for r in rows), "clicks": sum(len(r["points"]) for r in rows),
        "median_ms": median(r["elapsed_ms"] for r in rows),
    }


def breakdown(data):
    # Post-run diagnostics only. No task-specific vocabulary ever enters the planner.
    def words(row):
        text = row["instruction"]
        prefix, suffix = "Select words similar to ", " and click Submit."
        require(text.startswith(prefix) and text.endswith(suffix), "unexpected diagnostic prompt")
        return text[len(prefix):-len(suffix)].lower().split(", ")

    seen = {w for arm in ("dev1", "dev2") for row in data[arm].values() for w in words(row)}
    rows = list(data["enabled"].values())
    all_words = {w for row in rows for w in words(row)}
    figures = {"unique_instructions": len({r["instruction"] for r in rows}),
               "unique_frames": len({r["frame_sha256"] for r in rows}),
               "terms": len(all_words), "terms_in_exploration": len(all_words & seen),
               "by_request_length": {}, "by_exploration_overlap": {}}
    for row in rows:
        requested = words(row)
        overlap = "includes_new_term" if set(requested) - seen else "all_seen"
        for key, bucket in (("by_request_length", str(len(requested))), ("by_exploration_overlap", overlap)):
            entry = figures[key].setdefault(bucket, {"episodes": 0, "full_reward": 0})
            entry["episodes"] += 1
            entry["full_reward"] += int(row["success"])
    return figures


def packaged(root, protocol, data):
    def load(name, arm, start):
        payload = (root / (name + ".jsonl")).read_bytes()
        require(hashlib.sha256(payload).hexdigest() == protocol["packaged_records"][name], "package record drift")
        return validate(list(map(json.loads, payload.splitlines())), arm, protocol["packaged_release"], start)

    repeat = load("packaged-replay", "enabled", 1100)
    fields = ("points", "status", "done", "raw_reward", "success")
    changes = [a["seed"] for a, b in pair(data["enabled"], repeat) if any(a[k] != b[k] for k in fields)]
    enabled = load("fresh-on", "enabled", 1500)
    disabled = load("fresh-off", "disabled", 1500)
    pairs = list(pair(disabled, enabled))
    previous = {r["frame_sha256"] for arm in ("enabled", "dev1", "dev2") for r in data[arm].values()}
    current = {r["frame_sha256"] for r in enabled.values()}
    return {"repeated": len(repeat), "repeat_changes": changes, "fresh_pairs": len(pairs),
            "unique_fresh_frames": len(current), "frames_also_in_previous_runs": len(previous & current),
            "enabled": summarize(list(enabled.values())), "disabled": summarize(list(disabled.values())),
            "gains": sum(b["success"] and not a["success"] for a, b in pairs),
            "losses": sum(a["success"] and not b["success"] for a, b in pairs),
            "diagnostic": breakdown(dict(data, enabled=enabled))}


def score(root):
    protocol = json.loads((root / "protocol.json").read_bytes())
    require(set(protocol["records"]) == set(ARMS), "missing arm")
    data = {}
    for arm in ARMS:
        payload = (root / (arm + ".jsonl")).read_bytes()
        require(hashlib.sha256(payload).hexdigest() == protocol["records"][arm], "hash mismatch")
        data[arm] = validate([json.loads(line) for line in payload.splitlines()], arm, protocol["release"])
    summary = {arm: summarize(list(rows.values())) for arm, rows in data.items()}
    pairs = list(pair(data["disabled"], data["enabled"]))
    summary["target_pairs"] = {"n": len(pairs), "gains": sum(b["success"] and not a["success"] for a, b in pairs),
                               "losses": sum(a["success"] and not b["success"] for a, b in pairs)}
    controls = list(pair(data["control-off"], data["control-on"]))
    summary["control_pairs"] = {"n": len(controls), "changed_clicks": sum(
        a["points"] != b["points"] for a, b in controls)}
    summary["approval"] = approval(data["enabled"], data["hold"])
    # Prior failures are exploratory examples, disjoint from the new test.
    prior = root.parent / "native-goal-2026-12-13"
    for name, arm in [("after", "dev1"), ("frozen", "dev2")]:
        payload = (prior / (name + ".jsonl")).read_bytes()
        require(hashlib.sha256(payload).hexdigest() == protocol["historical"][name], "history changed")
        old = {(r["task"], r["seed"]): r for r in map(json.loads, payload.splitlines()) if r["task"] == TASK}
        require(old.keys() == data[arm].keys(), "incomplete history")
        for before, _ in pair(old, data[arm]):
            require(not before["success"] and not before["points"], "unexpected historical outcome")
    summary['diagnostic'] = breakdown(data)
    if "packaged_records" in protocol:
        summary["packaged"] = packaged(root, protocol, data)
    return summary


if __name__ == "__main__":
    print(json.dumps(score(Path(sys.argv[1])), indent=2))
