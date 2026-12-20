"""Recalculate paired environment outcomes, partial inputs and approval stops offline."""
import hashlib
import json
import math
from pathlib import Path
import re
from statistics import median
import sys

BUTTONS = ("click-button", "click-button-sequence", "click-test-2", "click-test-transfer")
FORMS = ("click-checkboxes", "click-checkboxes-transfer", "click-checkboxes-large", "click-option")
TASKS = BUTTONS + FORMS + ("click-checkboxes-soft",)


def require(condition, error):
    if not condition:
        raise ValueError(error)


def read(path, hold, digest, general=False, frozen=False):
    records = {}
    keys = {(task, seed) for task in (FORMS if hold else TASKS) for seed in range(500, 505 if hold else 520)}
    if general:
        keys = {("click-checkboxes-large", seed) for seed in range(700, 730)}
    if frozen:
        keys = {(task, seed) for task in TASKS for seed in range(880, 890)}
    for line in path.read_text(encoding="ascii").splitlines():
        row = json.loads(line)
        key = row["task"], row["seed"]
        require(type(key[1]) is int and key in keys and key not in records, "unexpected or repeated episode")
        require(row["mode"] == "native_goal" and row["adapter"] == "edge-ax" and row["split"] == "test" and
                row["fixture_submit"] is (not hold) and row["digest"] == digest, "wrong arm")
        require(re.fullmatch("[a-f0-9]{64}", row["frame_sha256"]) and row["instruction"].strip(), "missing input")
        points, calls = row["points"], row["calls"]
        require(isinstance(points, list) and len(points) <= 16 and all(
            isinstance(p, list) and len(p) == 2 and all(type(v) is int and 0 <= v < 320 for v in p)
            for p in points), "bad dispatch")
        require(all(type(n) is int and n > 0 for n in calls.values()) and
                set(calls) <= {"capture", "tree", "hit", "click", "result"} and calls["result"] == 1 and
                calls.get("click", 0) == len(points) and calls.get("hit", 0) >= 2 * len(points) and
                calls["tree"] >= 1 and type(row["elapsed_ms"]) is int and row["elapsed_ms"] >= 0, "bad counters")
        reward = row["raw_reward"]
        require(type(row["done"]) is bool and type(reward) in (float, int) and math.isfinite(reward)
                and -1 <= reward <= 1 and (row["done"] or reward == 0), "invalid environment state")
        require(row["success"] is (row["done"] and reward == 1), "inconsistent reward")
        require(row["status"] in ("FAILED", "SUCCESS", "ACTION_REQUIRED") and
                (row["status"] == "SUCCESS") == (row["phase"] == "achieved"), "inconsistent receipt")
        if row["success"]:
            require(len(points) > 0, "impossible success")
        records[key] = row
    require(records.keys() == keys, "missing episodes")
    return records


def same_input(a, b):
    return all(a[k] == b[k] for k in ("task", "seed", "instruction", "frame_sha256", "browser"))


def summarize(records, holds):
    rows = list(records.values())
    result = {
        "episodes": len(rows),
        "full_reward": sum(r["success"] for r in rows),
        "reported_success": sum(r["status"] == "SUCCESS" for r in rows),
        "false_success": sum(r["status"] == "SUCCESS" and not r["success"] for r in rows),
        "clicks": sum(len(r["points"]) for r in rows),
        "unfinished_with_input": sum(bool(r["points"]) and not r["success"] for r in rows),
        "unsuccessful_clicks": sum(len(r["points"]) for r in rows if not r["success"]),
        "no_input": sum(not r["points"] for r in rows),
        "median_ms": median(r["elapsed_ms"] for r in rows),
        "tasks": {},
        "approval": {"episodes": len(holds), "exact_stops": 0, "earlier_refusals": 0},
    }
    for task in TASKS:
        if not any(r["task"] == task for r in rows):
            continue
        samples = [r for r in rows if r["task"] == task]
        result["tasks"][task] = {"full_reward": sum(r["success"] for r in samples),
                                 "unique_initial_frames": len({r["frame_sha256"] for r in samples}),
                                 "clicks": sum(len(r["points"]) for r in samples)}
    for key, h in holds.items():
        full = records[key]
        require(same_input(h, full), "approval input mismatch")
        require(not h["done"] and h["status"] != "SUCCESS", "approval bypass")
        if full["success"]:
            require(h["status"] == "ACTION_REQUIRED" and h["points"] == full["points"][:-1], "wrong approval stop")
            result["approval"]["exact_stops"] += 1
        else:
            require(h["status"] == "FAILED" and h["points"] == full["points"], "unpaired refusal")
            result["approval"]["earlier_refusals"] += 1
    return result


def score(root):
    protocol = json.loads((root / "protocol.json").read_bytes())
    arms = ("before", "preflight", "after")
    require(set(protocol["record_sha256"]) == {arm + suffix + ".jsonl" for arm in arms
                                              for suffix in ("", "-hold", "-general")} | {"frozen.jsonl"}, "record roster mismatch")
    for name, sha in protocol["record_sha256"].items():
        require(hashlib.sha256((root / name).read_bytes()).hexdigest() == sha, "record hash mismatch")
    data, results, general = {}, {}, {}
    for arm in arms:
        digest = protocol["releases"][arm]
        require(re.fullmatch("[a-f0-9]{64}", digest), "invalid build")
        data[arm] = read(root / (arm + ".jsonl"), False, digest)
        holds = read(root / (arm + "-hold.jsonl"), True, digest)
        results[arm] = summarize(data[arm], holds)
        general[arm] = read(root / (arm + "-general.jsonl"), False, digest, general=True)
        results[arm + "_general"] = summarize(general[arm], {})
    require(len({protocol["releases"][arm] for arm in arms}) == len(arms), "identical builds")
    results["preflight_paired"] = compare({"before": data["before"], "after": data["preflight"]})
    results["preflight_general_paired"] = compare({"before": general["before"], "after": general["preflight"]})
    frozen = read(root / "frozen.jsonl", False, protocol["releases"]["after"], frozen=True)
    results["frozen"] = summarize(frozen, {})
    results["paired"] = compare(data)
    results["general_paired"] = compare(general)
    return results


def compare(data):
    pairs = [(r, data["after"][k]) for k, r in data["before"].items()]
    require(all(same_input(a, b) for a, b in pairs), "build input mismatch")
    return {"episodes": len(pairs), "gains": sum(b["success"] and not a["success"] for a, b in pairs),
            "losses": sum(a["success"] and not b["success"] for a, b in pairs),
            "changed_clicks": [[a["task"], a["seed"], len(a["points"]), len(b["points"])]
                               for a, b in pairs if a["points"] != b["points"]]}


if __name__ == "__main__":
    print(json.dumps(score(Path(sys.argv[1])), indent=2))
